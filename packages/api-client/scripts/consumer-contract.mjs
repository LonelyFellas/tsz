import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const documentation = new Set([
  "description",
  "title",
  "summary",
  "example",
  "examples",
  "externalDocs",
  "deprecated"
]);
const namedEntries = new Set([
  "properties",
  "patternProperties",
  "responses",
  "headers",
  "content",
  "encoding",
  "dependentSchemas",
  "dependentRequired",
  "mapping",
  "$defs"
]);

function sorted(value) {
  return Object.keys(value).sort();
}

function fingerprint(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function normalize(value, addReference, named = false) {
  if (Array.isArray(value))
    return value.map((item) => normalize(item, addReference));
  if (value === null || typeof value !== "object") return value;
  const result = Object.create(null);
  for (const key of sorted(value)) {
    if (!named && documentation.has(key)) continue;
    const item = value[key];
    if (!named && key === "$ref") addReference(item);
    if (!named && (key === "default" || key === "const" || key === "enum")) {
      result[key] = item;
    } else if (!named && key === "required" && Array.isArray(item)) {
      result[key] = [...item].sort();
    } else {
      result[key] = normalize(
        item,
        addReference,
        !named && namedEntries.has(key)
      );
    }
  }
  return result;
}

function shapeForConsumer(reference, schema, surface, errorCodes) {
  if (
    surface === "web" &&
    reference === "#/components/schemas/ProblemDetails"
  ) {
    // Web uses status, code and message. Admin consumes the structured editor
    // extensions, which may refer to Admin-only DTOs through this shared error.
    const {
      field_issues: _issues,
      meta: _meta,
      ...properties
    } = schema.properties;
    return { ...schema, properties };
  }
  if (reference === "#/components/schemas/ErrorCode") {
    // The global catalog mixes error codes from both applications.
    const { enum: catalog, ...shape } = schema;
    assert.ok(Array.isArray(catalog), "Missing API error code catalog");
    for (const code of errorCodes) {
      assert.ok(
        catalog.includes(code),
        `${surface} API error code missing: ${code}`
      );
    }
    return { ...shape, enum: errorCodes };
  }
  return schema;
}

export function buildConsumerContract(spec, surface, operations, errorCodes) {
  assert.ok(surface === "web" || surface === "admin", "Unknown API consumer");
  assert.ok(spec?.paths && spec?.components, "Invalid OpenAPI document");
  assert.ok(
    Array.isArray(operations) && operations.length > 0,
    "Empty API operation inventory"
  );
  assert.equal(
    new Set(operations).size,
    operations.length,
    "Duplicate API operation"
  );
  assert.ok(
    Array.isArray(errorCodes) &&
      errorCodes.every((code) => typeof code === "string"),
    "Invalid API error code inventory"
  );
  assert.equal(
    new Set(errorCodes).size,
    errorCodes.length,
    "Duplicate API error code"
  );
  const selectedErrorCodes = [...errorCodes].sort();

  const pending = new Set();
  const addReference = (reference) => {
    assert.match(
      reference,
      /^#\/components\/[^/]+\/[^/]+$/,
      "Unsupported OpenAPI reference"
    );
    pending.add(reference);
  };

  const operationHashes = Object.create(null);
  for (const key of [...operations].sort()) {
    const [method, path] = key.split(" ");
    assert.match(
      key,
      /^(get|post|put|patch|delete|head|options|trace) \/api\/v1\/\S+$/
    );
    const item = spec.paths[path];
    const operation = item?.[method];
    assert.ok(
      operation && !item.$ref,
      `API operation missing or unsupported: ${key}`
    );
    const security = operation.security ?? spec.security ?? [];
    for (const requirement of security) {
      for (const scheme of Object.keys(requirement)) {
        addReference(`#/components/securitySchemes/${scheme}`);
      }
    }
    operationHashes[key] = fingerprint(
      normalize(
        {
          pathParameters: item.parameters ?? [],
          parameters: operation.parameters ?? [],
          requestBody: operation.requestBody ?? null,
          responses: operation.responses,
          security
        },
        addReference
      )
    );
  }

  const components = Object.create(null);
  for (const reference of pending) {
    const [, , group, name] = reference.split("/");
    const decode = (segment) =>
      segment.replaceAll("~1", "/").replaceAll("~0", "~");
    const value = spec.components[decode(group)]?.[decode(name)];
    if (
      value === undefined &&
      surface === "web" &&
      reference === "#/components/schemas/LibrarySpace"
    ) {
      // The pinned Rust export already references this absent definition.
      // Treat the gap as a baseline value so a new gap or a resolution is visible.
      components[reference] = "unresolved";
      continue;
    }
    assert.ok(value !== undefined, `API component missing: ${reference}`);
    components[reference] = fingerprint(
      normalize(
        shapeForConsumer(reference, value, surface, selectedErrorCodes),
        addReference
      )
    );
  }
  if (selectedErrorCodes.length > 0)
    assert.ok(
      Object.hasOwn(components, "#/components/schemas/ErrorCode"),
      "API error code catalog is no longer referenced"
    );
  return {
    version: 1,
    surface,
    errorCodes: selectedErrorCodes,
    operations: operationHashes,
    components: Object.fromEntries(
      sorted(components).map((key) => [key, components[key]])
    )
  };
}

export function verifyConsumerContract(spec, expected, surface) {
  assert.equal(expected.version, 1, "Unsupported consumer contract version");
  assert.equal(expected.surface, surface, "Wrong consumer contract");
  const actual = buildConsumerContract(
    spec,
    surface,
    Object.keys(expected.operations),
    expected.errorCodes
  );
  for (const section of ["operations", "components"]) {
    for (const key of new Set([
      ...Object.keys(expected[section]),
      ...Object.keys(actual[section])
    ])) {
      assert.equal(
        actual[section][key],
        expected[section][key],
        `${surface} API contract differs: ${key}`
      );
    }
  }
}
