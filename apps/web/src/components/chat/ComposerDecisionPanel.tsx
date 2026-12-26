import { useGT } from "gt-react";
import { useEffect, useId, useState } from "react";

import { cn } from "~/lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ComposerBanner } from "./ComposerBanner";
import {
  composeDecisionAnswer,
  isSingleDecision,
  type DecisionChoice,
  type DecisionOption,
  type DecisionPrompt,
  type DecisionQuestion,
} from "./decisionOptions";
import {
  dismissDecisions,
  toggleDecisionChoice,
  useDecisionSendStore,
  type PendingDecisionSend,
} from "./decisionSend";

const NO_CHOICES: Readonly<Record<number, DecisionChoice>> = {};

/** The decisions a reply left open, as buttons that answer in the user's own words. */
export function ComposerDecisionPanel({
  prompt,
  onSend,
  onComplete,
}: {
  prompt: DecisionPrompt;
  /** Starts the countdown that sends this text. */
  onSend: (text: string) => void;
  /** Leaves this text in the composer for the user to finish. */
  onComplete: (text: string) => void;
}) {
  const gt = useGT();
  const optionId = useId();
  const { messageId, questions } = prompt;
  const single = isSingleDecision(questions) ? questions[0] : undefined;
  const choices =
    useDecisionSendStore((state) => state.choicesByMessageId[messageId]) ?? NO_CHOICES;
  const answeredCount = questions.filter((_, index) => choices[index] !== undefined).length;
  const heading =
    single === undefined
      ? gt`${{ count: questions.length }} decisions waiting for you`
      : (single.title ?? gt`Waiting for your decision`);

  return (
    <div data-decision-panel="true">
      <ComposerBanner.Row>
        <ComposerBanner.Content>
          <span className="min-w-0 text-sm font-medium wrap-anywhere" dir="auto">
            {heading}
          </span>
        </ComposerBanner.Content>
        <ComposerBanner.Actions className="self-start">
          <ComposerBanner.Dismiss
            aria-label={gt`Hide these options`}
            title={gt`Hide these options`}
            onClick={() => dismissDecisions(messageId)}
          />
        </ComposerBanner.Actions>
      </ComposerBanner.Row>
      <ComposerBanner.Scroll key={messageId}>
        <div className="px-1 pt-1 pb-1.5 sm:px-0.5">
          {single === undefined ? (
            <ol className="flex flex-col gap-3">
              {questions.map((question, index) => (
                // The list is parsed from one immutable reply, so positions identify its items.
                // oxlint-disable-next-line react/no-array-index-key
                <li key={index}>
                  <DecisionQuestionChoices
                    question={question}
                    number={index + 1}
                    choice={choices[index]}
                    onChoose={(choice) => toggleDecisionChoice(messageId, index, choice)}
                  />
                </li>
              ))}
            </ol>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {single.options.map((option, index) => (
                <li key={option.text} className="flex items-stretch gap-1.5">
                  <OptionButton
                    textId={`${optionId}-${index}`}
                    option={option}
                    number={index + 1}
                    onClick={() => (option.needsInput ? onComplete : onSend)(option.text)}
                  />
                  <Button
                    variant="ghost"
                    size="xs"
                    className="h-auto sm:h-auto"
                    aria-describedby={`${optionId}-${index}`}
                    title={gt`Put this answer in the message box to finish it`}
                    onClick={() => onComplete(option.text)}
                  >
                    {gt({ context: "verb, finish an answer by hand" })`Complete`}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </ComposerBanner.Scroll>
      {single === undefined ? (
        <div className="flex flex-wrap items-center justify-end gap-1.5 px-1 pt-1 pb-1.5 sm:px-0.5">
          <Button
            variant="ghost"
            size="sm"
            disabled={answeredCount === 0}
            title={gt`Put these answers in the message box to finish them`}
            onClick={() => onComplete(composeDecisionAnswer(questions, choices))}
          >
            {gt({ context: "verb, finish an answer by hand" })`Complete`}
          </Button>
          <Button
            size="sm"
            disabled={answeredCount === 0}
            onClick={() => {
              const text = composeDecisionAnswer(questions, choices);
              const hasBlank = questions.some((question, index) => {
                const choice = choices[index];
                return typeof choice === "number" && question.options[choice]?.needsInput === true;
              });
              (hasBlank ? onComplete : onSend)(text);
            }}
          >
            {gt`Send answers (${{ answered: answeredCount }} of ${{ total: questions.length }})`}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function OptionButton({
  textId,
  option,
  number,
  pressed,
  onClick,
}: {
  textId?: string;
  option: DecisionOption;
  number: number;
  pressed?: boolean;
  onClick: () => void;
}) {
  const gt = useGT();
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "flex min-h-11 min-w-0 flex-1 cursor-pointer items-start gap-2.5 rounded-lg border px-2.5 py-2 text-start outline-none transition-colors sm:min-h-9",
        "hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        pressed === true
          ? "border-primary bg-primary/10"
          : option.recommended
            ? "border-primary/60"
            : "border-border",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "flex size-5 flex-none items-center justify-center rounded-full text-2xs font-semibold tabular-nums",
          pressed === true || (pressed === undefined && option.recommended)
            ? "bg-primary text-primary-foreground"
            : "bg-foreground/10 text-foreground",
        )}
      >
        {number}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span id={textId} className="min-w-0 text-sm/5 text-foreground wrap-anywhere" dir="auto">
            {option.text}
          </span>
          {option.recommended ? (
            <Badge variant="secondary" size="sm">
              {gt`Recommended`}
            </Badge>
          ) : null}
        </span>
        {option.detail === null ? null : (
          <span className="line-clamp-3 text-xs text-secondary-label wrap-anywhere" dir="auto">
            {option.detail}
          </span>
        )}
      </span>
    </button>
  );
}

function DecisionQuestionChoices({
  question,
  number,
  choice,
  onChoose,
}: {
  question: DecisionQuestion;
  number: number;
  choice: DecisionChoice | undefined;
  onChoose: (choice: DecisionChoice) => void;
}) {
  const gt = useGT();
  const titleId = useId();
  const [onlyOption] = question.options;
  // One option is a yes-or-no question, so its text is what the user says yes or no to.
  const yesNo = question.options.length === 1 && onlyOption !== undefined ? onlyOption : null;
  const title = question.title ?? yesNo?.text ?? null;

  return (
    <div role="group" aria-labelledby={title === null ? undefined : titleId}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <div className="flex min-w-48 flex-1 flex-col gap-0.5 ps-1">
          <span id={titleId} className="text-sm/5 font-medium wrap-anywhere" dir="auto">
            {number}. {title ?? gt`Pick one`}
          </span>
          {yesNo !== null && question.title !== null ? (
            <span className="text-sm/5 wrap-anywhere" dir="auto">
              {yesNo.text}
            </span>
          ) : null}
          {yesNo?.detail ? (
            <span className="line-clamp-3 text-xs text-secondary-label wrap-anywhere" dir="auto">
              {yesNo.detail}
            </span>
          ) : null}
        </div>
        {yesNo === null ? null : (
          <div className="flex flex-none gap-1.5">
            <Button
              size="sm"
              variant={choice === 0 ? "default" : "outline"}
              aria-pressed={choice === 0}
              onClick={() => onChoose(0)}
            >
              {gt`Yes`}
            </Button>
            <Button
              size="sm"
              variant={choice === "declined" ? "default" : "outline"}
              aria-pressed={choice === "declined"}
              onClick={() => onChoose("declined")}
            >
              {gt`No`}
            </Button>
          </div>
        )}
      </div>
      {yesNo === null ? (
        <div className="mt-1.5 flex flex-col gap-1.5">
          {question.options.map((option, index) => (
            <OptionButton
              key={option.text}
              option={option}
              number={index + 1}
              pressed={choice === index}
              onClick={() => onChoose(index)}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Replaces the options during the countdown; the answer itself is already in the composer. */
export function ComposerDecisionCountdown({
  pending,
  onUndo,
}: {
  pending: PendingDecisionSend;
  onUndo: () => void;
}) {
  const gt = useGT();
  const [now, setNow] = useState(() => Date.now());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ticks the visible countdown while a decision waits to be sent
  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 200);
    return () => window.clearInterval(interval);
  }, []);
  const seconds = Math.max(1, Math.ceil((pending.sendsAt - now) / 1000));
  return (
    <ComposerBanner.Row data-decision-countdown="true">
      <ComposerBanner.Content>
        <span className="sr-only" role="status">
          {gt`Sending your answer. Press Esc to undo.`}
        </span>
        <span aria-hidden className="text-sm tabular-nums">
          {gt`Sending in ${{ seconds }} s`}
        </span>
      </ComposerBanner.Content>
      <ComposerBanner.Actions>
        <Button size="sm" variant="outline" onClick={onUndo}>
          {gt({ context: "verb, takes back an answer before it is sent" })`Undo`}
        </Button>
      </ComposerBanner.Actions>
    </ComposerBanner.Row>
  );
}
