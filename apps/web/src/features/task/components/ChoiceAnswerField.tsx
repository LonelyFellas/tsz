"use client";

import { useWebText } from "@/i18n/client";
import { webTask } from "@/i18n/messages/task";
import type { LearningQuestion } from "@tsz/types";
import { cn } from "@tsz/ui/lib/cn";

export function ChoiceAnswerField({
  question,
  value,
  disabled,
  onChange
}: {
  question: LearningQuestion;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const uiText = useWebText(webTask);
  const meaningChoice = question.meaning_choice;
  const options = meaningChoice?.options ?? question.options;
  return (
    <fieldset disabled={disabled} className="min-w-0">
      <legend className="mb-3 px-1 text-sm font-medium text-foreground-muted">
        {uiText("webTask:multiple_choice")}
      </legend>
      <div className="grid gap-3 sm:grid-cols-2">
        {options?.map((option, index) => (
          <label
            key={option.option_id}
            className="group flex min-h-16 min-w-0 cursor-pointer items-start gap-3 rounded-2xl border border-border bg-surface px-4 py-4 transition-colors hover:border-primary/50 has-checked:border-primary has-checked:bg-primary-muted has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-primary has-disabled:cursor-default has-disabled:opacity-60"
          >
            <input
              type="radio"
              name={`answer-${question.id}`}
              value={option.option_id}
              className="sr-only"
              checked={value === option.option_id}
              onChange={() => onChange(option.option_id)}
            />
            <span
              aria-hidden
              className="grid size-7 shrink-0 place-items-center rounded-full bg-muted text-xs font-medium tabular-nums text-foreground-muted group-has-checked:bg-primary group-has-checked:text-primary-foreground"
            >
              {index + 1}
            </span>
            <span
              className={cn(
                "min-w-0 flex-1 wrap-anywhere leading-7 text-foreground",
                "spelling" in option && "tsz-words text-lg"
              )}
            >
              {"definition" in option ? option.definition : option.spelling}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
