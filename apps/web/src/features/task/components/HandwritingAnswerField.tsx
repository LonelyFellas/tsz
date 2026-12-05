"use client";

import { useEffect, useId, useRef, useState, type PointerEvent } from "react";
import { Button } from "@tsz/ui/components/button";
import { Input } from "@tsz/ui/components/input";
import type { RecognizeHandwriting } from "@tsz/types";
import { useWebText } from "@/i18n/client";
import { webTask } from "@/i18n/messages/task";
import { api } from "@/lib/request";

type Stroke = RecognizeHandwriting["strokes"][number];

function paint(canvas: HTMLCanvasElement, strokes: Stroke[], aspect: number) {
  const context = canvas.getContext("2d");
  if (!context) return;
  const { width, height } = canvas;
  context.clearRect(0, 0, width, height);
  context.lineCap = context.lineJoin = "round";
  context.lineWidth = height * 0.024;
  context.fillStyle = context.strokeStyle = getComputedStyle(canvas).color;
  const scaleX = width / aspect;
  for (const stroke of strokes) {
    const first = stroke[0];
    if (!first) continue;
    context.beginPath();
    if (stroke.length === 1) {
      context.arc(
        first.x * scaleX,
        first.y * height,
        context.lineWidth / 2,
        0,
        Math.PI * 2
      );
      context.fill();
    } else {
      context.moveTo(first.x * scaleX, first.y * height);
      for (const point of stroke.slice(1))
        context.lineTo(point.x * scaleX, point.y * height);
      context.stroke();
    }
  }
}

export function HandwritingAnswerField({
  runId,
  questionId,
  value,
  disabled,
  handwritingAvailable,
  onChange,
  onRecognitionChange
}: {
  runId: string;
  questionId: string;
  value: string;
  disabled: boolean;
  handwritingAvailable: boolean;
  onChange: (answer: string) => void;
  onRecognitionChange: (questionId: string, pending: boolean) => void;
}) {
  const text = useWebText(webTask);
  const answerId = useId();
  const board = useRef<HTMLCanvasElement>(null);
  const strokes = useRef<Stroke[]>([]);
  const active = useRef<{ id: number; points: Stroke } | null>(null);
  const aspect = useRef(1);
  const request = useRef<AbortController | null>(null);
  const [keyMode, setKeyMode] = useState(false);
  const [ink, setInk] = useState(false);
  const [canRecognize, setCanRecognize] = useState(false);
  const [drawing, setDrawing] = useState(false);
  const [loading, setLoading] = useState(false);
  // Keep the current pointer or cancel action available if capabilities refresh mid-answer.
  const hasHandwriting = handwritingAvailable || drawing || loading;
  const showBoard = hasHandwriting && !keyMode;
  const [recognized, setRecognized] = useState(false);
  const [error, setError] = useState<"failed" | "empty" | null>(null);

  useEffect(
    () => () => {
      if (!request.current) return;
      request.current.abort();
      request.current = null;
      onRecognitionChange(questionId, false);
    },
    [onRecognitionChange, questionId]
  );
  useEffect(() => {
    if (!showBoard) return;
    const canvas = board.current;
    if (!canvas) return;
    const resize = () => {
      const bounds = canvas.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.ceil(bounds.width * ratio);
      canvas.height = Math.ceil(bounds.height * ratio);
      paint(canvas, strokes.current, aspect.current);
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [showBoard]);

  function redraw() {
    if (!board.current) return;
    const paths = active.current
      ? [...strokes.current, active.current.points]
      : strokes.current;
    paint(board.current, paths, aspect.current);
  }

  function syncInk() {
    setInk(strokes.current.length > 0);
    setCanRecognize(strokes.current.some((stroke) => stroke.length > 1));
    redraw();
  }

  function point(event: globalThis.PointerEvent, bounds: DOMRect) {
    const clamp = (n: number) => Math.min(0.998, Math.max(0.002, n));
    return {
      x: clamp((event.clientX - bounds.left) / bounds.width) * aspect.current,
      y: clamp((event.clientY - bounds.top) / bounds.height),
      t: Math.round(event.timeStamp)
    };
  }

  function start(event: PointerEvent<HTMLCanvasElement>) {
    if (disabled || request.current || event.button !== 0 || active.current)
      return;
    const bounds = event.currentTarget.getBoundingClientRect();
    event.preventDefault();
    if (!strokes.current.length) aspect.current = bounds.width / bounds.height;
    event.currentTarget.setPointerCapture(event.pointerId);
    active.current = {
      id: event.pointerId,
      points: [point(event.nativeEvent, bounds)]
    };
    discardResult();
    setDrawing(true);
    redraw();
  }

  function move(event: PointerEvent<HTMLCanvasElement>) {
    const stroke = active.current;
    if (stroke?.id !== event.pointerId) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const samples = event.nativeEvent.getCoalescedEvents?.();
    for (const sample of samples?.length ? samples : [event.nativeEvent]) {
      const next = point(sample, bounds);
      const last = stroke.points.at(-1)!;
      if (Math.hypot(next.x - last.x, next.y - last.y) >= 0.004)
        stroke.points.push(next);
    }
    redraw();
  }

  function finish(event: PointerEvent<HTMLCanvasElement>, keep: boolean) {
    if (active.current?.id !== event.pointerId) return;
    if (keep) {
      move(event);
      strokes.current.push(active.current.points);
      discardResult();
    }
    active.current = null;
    setDrawing(false);
    syncInk();
  }

  function discardResult() {
    setRecognized(false);
    setError(null);
    onChange("");
  }

  function editInk(clear: boolean) {
    if (clear) strokes.current = [];
    else strokes.current.pop();
    discardResult();
    syncInk();
  }

  function switchMode() {
    if (request.current) {
      request.current.abort();
      request.current = null;
      onRecognitionChange(questionId, false);
      setLoading(false);
    }
    setKeyMode((mode) => !mode);
  }

  async function recognize() {
    if (!canRecognize || disabled || active.current || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    onRecognitionChange(questionId, true);
    setLoading(true);
    setError(null);
    try {
      const payload = strokes.current.map((stroke) =>
        stroke.map(({ x, y, t }) => ({ x: x * 256, y: y * 256, t }))
      );
      const result = await api.learning.recognizeHandwriting(
        runId,
        questionId,
        { strokes: payload },
        { signal: controller.signal }
      );
      if (request.current !== controller || controller.signal.aborted) return;
      const answer = result.text.trim().replace(/[\r\n]+/g, " ");
      if (!answer || answer.length > 200) {
        setError("empty");
        return;
      }
      setRecognized(true);
      onChange(answer);
    } catch {
      if (!controller.signal.aborted && request.current === controller)
        setError("failed");
    } finally {
      if (request.current === controller && !controller.signal.aborted) {
        request.current = null;
        onRecognitionChange(questionId, false);
        setLoading(false);
      }
    }
  }

  const showInput = !showBoard || recognized || Boolean(value);
  const showResult = showBoard && recognized;
  return (
    <div className="grid w-full gap-3">
      <div className="flex select-none flex-wrap items-center justify-between gap-2 [-webkit-touch-callout:none]">
        {hasHandwriting ? (
          <span className="px-1 text-sm font-medium text-foreground-muted">
            {text("webTask:practice_answer")}
          </span>
        ) : (
          <label
            htmlFor={answerId}
            className="px-1 text-sm font-medium text-foreground-muted"
          >
            {text("webTask:practice_answer")}
          </label>
        )}
        {hasHandwriting && (
          <Button
            type="button"
            variant="secondary"
            size="compact"
            className="ml-auto"
            disabled={disabled || drawing}
            onClick={switchMode}
          >
            {text(
              keyMode
                ? "webTask:handwriting_use_ink"
                : "webTask:handwriting_use_keyboard"
            )}
          </Button>
        )}
      </div>
      {showBoard && (
        <>
          <div
            className="relative touch-none select-none overflow-hidden rounded-2xl border border-border bg-surface [-webkit-touch-callout:none]"
            aria-busy={loading}
            onContextMenu={(event) => event.preventDefault()}
          >
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-4 top-3/4 border-t border-dashed border-border"
            />
            {!ink && !drawing && (
              <span
                aria-hidden
                className="pointer-events-none absolute inset-x-4 top-1/2 -translate-y-1/2 text-sm text-foreground-subtle"
              >
                {text("webTask:write_answer_here")}
              </span>
            )}
            <canvas
              ref={board}
              role="img"
              aria-label={text("webTask:handwriting_board")}
              className="relative block h-36 w-full touch-none cursor-crosshair select-none text-foreground sm:h-44"
              onPointerDown={start}
              onPointerMove={move}
              onPointerUp={(event) => finish(event, true)}
              onPointerCancel={(event) => finish(event, false)}
              onLostPointerCapture={(event) => finish(event, false)}
            />
          </div>
          <p className="text-xs text-foreground-muted">
            {text("webTask:handwriting_cloud")}
          </p>
          <div className="flex select-none flex-wrap items-center gap-2 [-webkit-touch-callout:none]">
            <Button
              type="button"
              variant="ghost"
              disabled={disabled || drawing || loading || !ink}
              onClick={() => editInk(false)}
            >
              {text("webTask:handwriting_undo")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={disabled || drawing || loading || !ink}
              onClick={() => editInk(true)}
            >
              {text("webTask:handwriting_clear")}
            </Button>
            <Button
              className="ml-auto"
              type="button"
              variant="outline"
              disabled={disabled || drawing || loading || !canRecognize}
              onClick={() => void recognize()}
            >
              {text(
                loading
                  ? "webTask:handwriting_recognizing"
                  : "webTask:handwriting_recognize"
              )}
            </Button>
          </div>
          {error && (
            <p role="alert" className="text-sm text-danger">
              {text(
                error === "empty"
                  ? "webTask:handwriting_empty_result"
                  : "webTask:handwriting_failed"
              )}
            </p>
          )}
        </>
      )}
      {showInput && (
        <div className="grid gap-2">
          {hasHandwriting && (
            <label htmlFor={answerId} className="text-sm font-medium">
              {text(
                showResult
                  ? "webTask:handwriting_result"
                  : "webTask:english_spelling"
              )}
            </label>
          )}
          <Input
            id={answerId}
            aria-label={
              hasHandwriting ? undefined : text("webTask:english_spelling")
            }
            className={
              !showBoard
                ? "font-[family-name:var(--tsz-font-words)] min-h-20 rounded-2xl px-4 text-lg sm:px-6 sm:text-2xl"
                : undefined
            }
            placeholder={
              !showBoard
                ? text("webTask:enter_the_english_spelling")
                : undefined
            }
            value={value}
            onFocus={() => {
              if (!handwritingAvailable) setKeyMode(true);
            }}
            onChange={(event) => onChange(event.target.value)}
            disabled={disabled || loading || drawing}
            aria-describedby={showResult ? `${answerId}-hint` : undefined}
            autoCapitalize="none"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            maxLength={200}
            type="text"
          />
          {showResult && (
            <p
              id={`${answerId}-hint`}
              className="text-xs text-foreground-muted"
            >
              {text("webTask:handwriting_confirm_result")}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
