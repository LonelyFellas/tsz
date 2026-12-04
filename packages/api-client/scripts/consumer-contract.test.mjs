import assert from "node:assert/strict";
import test from "node:test";
import {
  buildConsumerContract,
  verifyConsumerContract
} from "./consumer-contract.mjs";

const webPath = "/api/v1/me";
const adminPath = "/api/v1/admin/drafts";
const sharedPath = "/api/v1/i18n/capabilities";
const ref = (schema) => ({ $ref: "#/components/schemas/" + schema });
const route = (schema) => ({
  get: {
    responses: {
      200: { content: { "application/json": { schema: ref(schema) } } },
      400: {
        content: {
          "application/problem+json": { schema: ref("ProblemDetails") }
        }
      }
    }
  }
});

function fixture() {
  const spec = {
    paths: {
      [webPath]: route("Profile"),
      [adminPath]: route("Draft"),
      [sharedPath]: route("Capabilities")
    },
    components: {
      schemas: {
        Profile: {
          type: "object",
          properties: { description: { type: "string" } }
        },
        Draft: { type: "object", properties: { entry: ref("DraftEntry") } },
        DraftEntry: { type: "string" },
        Capabilities: { type: "string", enum: ["v1"] },
        ProblemDetails: {
          type: "object",
          required: ["code"],
          properties: {
            code: ref("ErrorCode"),
            field_issues: ref("DraftEntry")
          }
        },
        ErrorCode: {
          type: "string",
          enum: ["web_error", "admin_error", "shared_error"]
        }
      }
    }
  };
  const web = buildConsumerContract(
    spec,
    "web",
    ["get " + webPath, "get " + sharedPath],
    ["web_error", "shared_error"]
  );
  const admin = buildConsumerContract(
    spec,
    "admin",
    ["get " + adminPath, "get " + sharedPath],
    ["admin_error", "shared_error"]
  );
  return { spec, web, admin };
}

test("an Admin-only operation, error code or editor schema does not block Web", () => {
  const { spec, web, admin } = fixture();
  delete spec.paths[adminPath];
  assert.doesNotThrow(() => verifyConsumerContract(spec, web, "web"));
  assert.throws(
    () => verifyConsumerContract(spec, admin, "admin"),
    /operation missing/
  );

  spec.paths[adminPath] = route("Draft");
  spec.components.schemas.ErrorCode.enum.push("another_admin_error");
  spec.components.schemas.DraftEntry.type = "integer";
  assert.doesNotThrow(() => verifyConsumerContract(spec, web, "web"));
  assert.throws(
    () => verifyConsumerContract(spec, admin, "admin"),
    /DraftEntry|ErrorCode/
  );
});

test("consumer-specific and shared schema changes fail only their dependent gates", () => {
  const { spec, web, admin } = fixture();
  spec.components.schemas.Profile.description = "Help text alone is compatible";
  assert.doesNotThrow(() => verifyConsumerContract(spec, web, "web"));
  spec.components.schemas.Profile.properties.description.type = "number";
  assert.throws(() => verifyConsumerContract(spec, web, "web"), /Profile/);
  assert.doesNotThrow(() => verifyConsumerContract(spec, admin, "admin"));
  spec.components.schemas.Profile.properties.description.type = "string";
  spec.components.schemas.Capabilities.enum.push("v2");
  assert.throws(() => verifyConsumerContract(spec, web, "web"), /Capabilities/);
  assert.throws(
    () => verifyConsumerContract(spec, admin, "admin"),
    /Capabilities/
  );
});

test("removing an error code fails the gate for the consumers that use it", () => {
  const { spec, web, admin } = fixture();
  const codes = spec.components.schemas.ErrorCode;
  codes.enum = ["admin_error", "shared_error"];
  assert.throws(
    () => verifyConsumerContract(spec, web, "web"),
    /web API error code missing: web_error/
  );
  assert.doesNotThrow(() => verifyConsumerContract(spec, admin, "admin"));
  codes.enum = ["web_error", "shared_error"];
  assert.doesNotThrow(() => verifyConsumerContract(spec, web, "web"));
  assert.throws(
    () => verifyConsumerContract(spec, admin, "admin"),
    /admin API error code missing: admin_error/
  );
  codes.enum = ["web_error", "admin_error"];
  assert.throws(
    () => verifyConsumerContract(spec, web, "web"),
    /web API error code missing: shared_error/
  );
  assert.throws(
    () => verifyConsumerContract(spec, admin, "admin"),
    /admin API error code missing: shared_error/
  );
});

test("checks auth requirements, headers and required request fields", () => {
  const { spec } = fixture();
  const operation = spec.paths[webPath].get;
  spec.components.securitySchemes = {
    bearer: { type: "http", scheme: "bearer" }
  };
  operation.security = [{ bearer: [] }];
  operation.parameters = [
    {
      in: "header",
      name: "X-API-Version",
      required: true,
      schema: { const: "v1" }
    }
  ];
  operation.requestBody = {
    required: true,
    content: {
      "application/json": {
        schema: {
          type: "object",
          properties: {
            version: { type: "string" }
          },
          required: ["version"]
        }
      }
    }
  };
  const web = buildConsumerContract(spec, "web", ["get " + webPath], []);
  operation.parameters[0].schema.const = "v2";
  assert.throws(
    () => verifyConsumerContract(spec, web, "web"),
    /get \/api\/v1\/me/
  );
  operation.parameters[0].schema.const = "v1";
  operation.requestBody.required = false;
  assert.throws(
    () => verifyConsumerContract(spec, web, "web"),
    /get \/api\/v1\/me/
  );
  operation.requestBody.required = true;
  spec.components.securitySchemes.bearer.scheme = "basic";
  assert.throws(
    () => verifyConsumerContract(spec, web, "web"),
    /securitySchemes\/bearer/
  );
});

test("requires referenced schemas and validates the snapshot owner", () => {
  const { spec, web } = fixture();
  assert.throws(
    () => verifyConsumerContract(spec, web, "admin"),
    /Wrong consumer/
  );
  delete spec.components.schemas.Profile;
  assert.throws(
    () => verifyConsumerContract(spec, web, "web"),
    /component missing.*Profile/
  );
  spec.paths[webPath] = route("LibrarySpace");
  assert.throws(
    () => buildConsumerContract(spec, "web", ["get " + webPath], []),
    /component missing.*LibrarySpace/
  );
  spec.components.schemas.LibrarySpace = {
    type: "string",
    enum: ["owned", "favorites"]
  };
  const baseline = buildConsumerContract(spec, "web", ["get " + webPath], []);
  assert.doesNotThrow(() => verifyConsumerContract(spec, baseline, "web"));
  spec.components.schemas.LibrarySpace.enum.pop();
  assert.throws(
    () => verifyConsumerContract(spec, baseline, "web"),
    /LibrarySpace/
  );
});
