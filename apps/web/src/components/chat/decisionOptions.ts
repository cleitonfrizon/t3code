/**
 * Reads the decisions an agent leaves at the end of a reply, so the composer can offer them as
 * buttons. The replies are prose, so this only accepts the shapes agents really write under the
 * heading: numbered options, several numbered groups, and items with nested options.
 */
export interface DecisionOption {
  /** Exactly what a click sends. */
  readonly text: string;
  readonly detail: string | null;
  readonly recommended: boolean;
  /** Has a blank to fill, so it can only be completed, never sent as is. */
  readonly needsInput: boolean;
}

export interface DecisionQuestion {
  readonly title: string | null;
  readonly options: ReadonlyArray<DecisionOption>;
}

/** The fields read from a timeline row; tool calls and the like carry no `messageId`. */
interface DecisionSourceItem {
  readonly type: string;
  readonly messageId?: string;
  readonly text?: string;
  readonly textOmitted?: boolean | undefined;
  readonly streaming?: boolean;
}

export interface DecisionPrompt {
  readonly messageId: string;
  readonly questions: ReadonlyArray<DecisionQuestion>;
}

/** Past this, a list is a report rather than something to click through. */
const MAX_OPTIONS = 24;

const HEADING =
  /^[\s>#*_]*(?:\p{Extended_Pictographic}\uFE0F?\s*)?[*_]*Decis(?:ões|ão) que aguardam? você(?!\p{L})/iu;
const NEXT_SECTION =
  /^[\s>#*_]*(?:\p{Extended_Pictographic}\uFE0F?\s*)?[*_]*(?:Custo da tarefa|O que foi feito|O que falta|Próximo passo|Resumo de encerramento|Status:)/iu;
/** "Nenhuma." closes the section: a list after it is about something else. */
const NOTHING_OPEN = /^nenhuma(?!\s*\p{L})/iu;
const LIST_ITEM = /^(\s*)(?:(\d{1,2})[.)]|([-*•]))\s+(.*)$/u;
const QUOTED = /^(?:"(.+?)"|“(.+?)”|`(.+?)`)(?=$|[\s.,:;()!?])/u;
const INLINE_QUOTED = /^([^"“`]{1,240}?:)\s*((?:["“`]).+)$/u;
/** Joins alternatives written on one line: `"A" (recomendada) ou "B"`, `"A" · "B"`. */
const ALTERNATIVE = /[\s,;.]*(?:(?<!\p{L})ou|[·|/])\s+(?=["“`])/iu;
const RECOMMENDED = /(?:^|[\s(])recomend(?:ad[oa]|o)(?![\p{L}])/iu;
const ALL_INDEPENDENT =
  /recomendo (?:as|os) (?:duas|dois|três|quatro|cinco|seis|sete|\d+)|recomendo tod[ao]s|quais delas|quais deles|frases recomendadas/iu;
const BLANK = /_{2,}|\[(?:\.\.\.|…)\]|<\p{L}[^<>]{0,30}>/u;

function stripMarkdown(text: string): string {
  return (
    text
      .replace(/\[([^\]]+)\]\([^)\s]*\)/gu, "$1")
      .replace(/\*\*/gu, "")
      // Exactly two on each side: a longer run is a blank to fill.
      .replace(/(?<!_)__(?!_)([^_]+)(?<!_)__(?!_)/gu, "$1")
      .replace(/\s+/gu, " ")
      .trim()
  );
}

function cleanDetail(rest: string): string | null {
  const detail = stripMarkdown(rest)
    .replace(/^[\s.,:;–—-]+/u, "")
    .replace(/^\(recomend(?:ad[oa]|o)\)[\s.,:;–—-]*/iu, "")
    .replace(/^\(recomend(?:ad[oa]|o)[\s,:;–—-]+(.*)\)([.\s]*)$/iu, "$1")
    .replace(/^\(([^()]*)\)$/u, "$1")
    .trim();
  return detail.length > 0 ? detail : null;
}

function cleanTitle(text: string): string | null {
  const title = stripMarkdown(text)
    .replace(/[\s:]+$/u, "")
    .trim();
  return title.length > 0 ? title : null;
}

/** Drops emphasis, a leading "(recomendada)" and an "1a." label, which can come before the quote. */
function unwrapItem(content: string): { content: string; recommended: boolean } {
  const plain = content.replace(/\*\*/gu, "").trim();
  const labelled = plain.replace(/^\d?[a-h][.)]\s+(?=["“`(])/u, "");
  const leading = /^\(recomend(?:ad[oa]|o)[^)]*\)\s*/iu.exec(labelled);
  return leading
    ? { content: labelled.slice(leading[0].length), recommended: true }
    : { content: labelled, recommended: false };
}

/** The quoted answers an item starts with; none when it does not start with a quote. */
function quotedOptions(raw: string): DecisionOption[] {
  const { content, recommended } = unwrapItem(raw);
  const options: DecisionOption[] = [];
  let remaining = content;
  for (;;) {
    const match = QUOTED.exec(remaining);
    const text = (match?.[1] ?? match?.[2] ?? match?.[3] ?? "").trim();
    if (!match || !/[\p{L}\p{N}]/u.test(text)) return options;
    const rest = remaining.slice(match[0].length);
    const next = ALTERNATIVE.exec(rest);
    const about = next ? rest.slice(0, next.index) : rest;
    options.push({
      text,
      detail: cleanDetail(about),
      recommended: (recommended && options.length === 0) || RECOMMENDED.test(about),
      needsInput: BLANK.test(text),
    });
    if (!next) return options;
    remaining = rest.slice(next.index + next[0].length);
  }
}

function plainOption(content: string): DecisionOption | null {
  const recommended = /\(recomend(?:ad[oa]|o)[^)]*\)/iu.test(content);
  const text = stripMarkdown(content.replace(/\s*\(recomend(?:ad[oa]|o)[^)]*\)/iu, ""));
  // An unquoted sentence is only clearly an answer while it is short.
  if (text.length === 0 || text.length > 140 || !/\p{L}/u.test(text)) return null;
  return { text, detail: null, recommended, needsInput: BLANK.test(text) };
}

/** The lines under the last heading, without fenced code, up to the next section of the reply. */
function decisionLines(message: string): { intro: string; lines: string[] } | null {
  let intro: string | null = null;
  let lines: string[] = [];
  let closed = false;
  let fence: string | null = null;
  for (const line of message.split(/\r?\n/u)) {
    const marker = /^\s*(```+|~~~+)/u.exec(line)?.[1];
    if (marker !== undefined) {
      if (fence === null) fence = marker;
      else if (marker.startsWith(fence)) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const heading = HEADING.exec(line);
    if (heading) {
      intro = line.slice(heading[0].length).replace(/^[\s:*_]+/u, "");
      lines = [];
      closed = false;
    } else if (intro !== null && !closed) {
      if (NEXT_SECTION.test(line)) closed = true;
      else lines.push(line);
    }
  }
  return intro === null ? null : { intro, lines };
}

interface DecisionItem {
  readonly number: number | null;
  readonly content: string;
  readonly options: ReadonlyArray<DecisionOption>;
  /** The options are nested in, or written after, this item's own title. */
  readonly title: string | null;
  readonly nestsOptions: boolean;
}

function readItem(line: string, nextLine: string | undefined): DecisionItem | null {
  const item = LIST_ITEM.exec(line);
  if (!item) return null;
  const number = item[2] === undefined ? null : Number(item[2]);
  const content = (item[4] ?? "").trim();
  const options = quotedOptions(content);
  if (options.length > 0) return { number, content, options, title: null, nestsOptions: false };
  const next = nextLine === undefined ? null : LIST_ITEM.exec(nextLine);
  const nestsOptions =
    next !== null &&
    quotedOptions((next[4] ?? "").trim()).length > 0 &&
    ((next[1] ?? "").length > (item[1] ?? "").length || (number !== null && next[3] !== undefined));
  if (nestsOptions) {
    return { number, content, options: [], title: cleanTitle(content), nestsOptions };
  }
  const inline = INLINE_QUOTED.exec(unwrapItem(content).content);
  const inlineOptions = inline ? quotedOptions(inline[2] ?? "") : [];
  return {
    number,
    content,
    options: inlineOptions,
    title: inlineOptions.length > 0 ? cleanTitle(inline?.[1] ?? "") : null,
    nestsOptions: false,
  };
}

export function parseDecisionQuestions(message: string): ReadonlyArray<DecisionQuestion> {
  const section = decisionLines(message);
  if (section === null) return [];
  const opening = section.intro || (section.lines.find((line) => line.trim().length > 0) ?? "");
  if (NOTHING_OPEN.test(stripMarkdown(opening.replace(/^\s*[-*•]\s+/u, "")))) return [];
  const introItems = /^(?:["“`]|\d{1,2}[.)]\s)/u.test(section.intro)
    ? section.intro
        .split(/\s·\s(?=\d{1,2}[.)]\s)/u)
        .map((part) => (LIST_ITEM.test(part) ? part : `- ${part}`))
    : [];
  const lines = [...introItems, ...section.lines].filter((line) => line.trim().length > 0);
  const items = lines.map((line, index) => readItem(line, lines[index + 1]));
  const hasQuotes = items.some((item) => item !== null && item.options.length > 0);
  // An item that holds its own alternatives or title is a whole decision, and so are its siblings.
  const eachItemIsADecision = items.some(
    (item) =>
      item !== null &&
      item.number !== null &&
      (item.options.length > 1 || item.title !== null) &&
      !item.nestsOptions,
  );

  const questions: Array<{ title: string | null; options: DecisionOption[] }> = [];
  let current: (typeof questions)[number] | null = null;
  // Text since the last option. It names the next group, or it was a remark about the last one.
  let pendingTitle: string | null = null;
  let lastNumber = 0;
  const open = (title: string | null) => {
    const question = { title, options: [] as DecisionOption[] };
    questions.push(question);
    pendingTitle = null;
    lastNumber = 0;
    return question;
  };
  for (const [index, line] of lines.entries()) {
    const item = items[index] ?? null;
    if (item === null) {
      // An indented line continues the option above it.
      if (!/^\s{2,}/u.test(line)) pendingTitle = cleanTitle(line);
      continue;
    }
    if (item.nestsOptions) {
      current = open(item.title);
      continue;
    }
    if (
      item.title !== null ||
      item.options.length > 1 ||
      (item.number !== null && eachItemIsADecision && item.options.length > 0)
    ) {
      open(
        item.title ?? (item.number === null || item.number === 1 ? pendingTitle : null),
      ).options.push(...item.options);
      current = null;
      continue;
    }
    // Without quotes anywhere, short numbered sentences are the answers themselves.
    const plain = item.number === null || hasQuotes ? null : plainOption(item.content);
    const option = item.options[0] ?? plain;
    if (option === null || option === undefined) continue;
    const continues =
      item.number === null
        ? pendingTitle === null
        : current?.options.length === 0 || item.number === lastNumber + 1;
    if (current === null || !continues) current = open(pendingTitle);
    current.options.push(option);
    pendingTitle = null;
    lastNumber = item.number ?? 0;
  }

  const answered = questions.filter((question) => question.options.length > 0);
  if (answered.reduce((total, question) => total + question.options.length, 0) > MAX_OPTIONS) {
    return [];
  }
  return answered.flatMap((question) => {
    // "Recomendo as três": the list holds separate decisions, not alternatives.
    const context = `${answered.length === 1 ? section.intro : ""} ${question.title ?? ""}`;
    const independent =
      question.options.length > 1 &&
      (ALL_INDEPENDENT.test(context) ||
        question.options.filter((option) => option.recommended).length > 1);
    return independent
      ? question.options.map((option) => ({ title: null, options: [option] }))
      : [question];
  });
}

/** One result per reply, so a read while other rows change returns the same object. */
const promptsByReply = new WeakMap<DecisionSourceItem, DecisionPrompt | null>();

function readDecisionPrompt(reply: DecisionSourceItem): DecisionPrompt | null {
  let prompt = promptsByReply.get(reply);
  if (prompt === undefined) {
    const questions = parseDecisionQuestions(reply.text ?? "");
    prompt =
      reply.messageId !== undefined && questions.length > 0
        ? { messageId: reply.messageId, questions }
        : null;
    promptsByReply.set(reply, prompt);
  }
  return prompt;
}

/**
 * The decisions still open in a thread: those of the replies after the user's last message.
 * Runs on each streamed word, so it stops at the end of the list while a reply is being written.
 */
export function openDecisionPrompt(
  rows: ReadonlyArray<{ readonly item: DecisionSourceItem }>,
): DecisionPrompt | null {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const item = rows[index]?.item;
    if (item === undefined || item.type === "user_message") return null;
    if (item.type !== "assistant_message") continue;
    if (item.streaming || item.textOmitted) return null;
    if (/que aguardam? você/iu.test(item.text ?? "")) return readDecisionPrompt(item);
  }
  return null;
}

/** Whether one click answers everything; otherwise answers are picked first and sent together. */
export function isSingleDecision(questions: ReadonlyArray<DecisionQuestion>): boolean {
  return questions.length === 1 && (questions[0]?.options.length ?? 0) > 0;
}

/** `null` leaves a question out, "declined" says no to a question with a single option. */
export type DecisionChoice = number | "declined";

/** The part of a title that names the decision: "Vigia externo. Sem ele, ..." is "Vigia externo". */
function shortTitle(title: string): string {
  const name = title.replace(/^[A-H][.)]\s+/u, "");
  const end = name.search(/(?<=[\p{L}\p{N}#)]{3})(?:[.;:](?:\s|$)|\s\()/u);
  return (end > 0 ? name.slice(0, end) : name).trim();
}

/** One line per answer. The question's title goes along, since "Deixa como está" says little alone. */
export function composeDecisionAnswer(
  questions: ReadonlyArray<DecisionQuestion>,
  choices: Readonly<Record<number, DecisionChoice>>,
): string {
  const answers = questions.flatMap((question, index) => {
    const choice = choices[index];
    if (choice === undefined) return [];
    const option = question.options[choice === "declined" ? 0 : choice];
    if (option === undefined) return [];
    const answer = choice === "declined" ? `Não: "${option.text}"` : option.text;
    return [question.title === null ? answer : `${shortTitle(question.title)}: ${answer}`];
  });
  return answers.length > 1 ? answers.map((answer) => `- ${answer}`).join("\n") : answers.join("");
}
