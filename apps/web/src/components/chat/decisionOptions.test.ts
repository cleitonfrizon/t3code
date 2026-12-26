import { describe, expect, it } from "vite-plus/test";

import {
  composeDecisionAnswer,
  isSingleDecision,
  openDecisionPrompt,
  parseDecisionQuestions,
} from "./decisionOptions";

const texts = (reply: string) =>
  parseDecisionQuestions(reply).map((question) => ({
    title: question.title,
    options: question.options.map((option) => option.text),
  }));

describe("parseDecisionQuestions", () => {
  it("reads one decision with numbered, quoted answers", () => {
    const [question] = parseDecisionQuestions(
      [
        "**O que falta:** publicar.",
        "",
        "**Decisões que aguardam você:**",
        '1. "Pode publicar agora" (recomendada): vai ao ar hoje.',
        '2. "Deixa para segunda"',
        "",
        "**Custo da tarefa:** US$ 1,00",
        '3. "Fora da seção"',
      ].join("\n"),
    );
    expect(question).toEqual({
      title: null,
      options: [
        {
          text: "Pode publicar agora",
          detail: "vai ao ar hoje.",
          recommended: true,
          needsInput: false,
        },
        { text: "Deixa para segunda", detail: null, recommended: false, needsInput: false },
      ],
    });
  });

  it("reads a recommendation written before the quote and inside emphasis", () => {
    const [question] = parseDecisionQuestions(
      'Decisões que aguardam você:\n1. **(recomendada) "Segue assim"**\n2. **"Volta ao anterior"**',
    );
    expect(question?.options.map((option) => [option.text, option.recommended])).toEqual([
      ["Segue assim", true],
      ["Volta ao anterior", false],
    ]);
  });

  it("splits decisions that carry their own alternatives", () => {
    expect(
      texts(
        [
          "**Decisões que aguardam você:**",
          '1. Relatório: "Manda agora" (recomendada) ou "Espera a revisão"',
          '2. Backup: "Liga" · "Deixa desligado"',
        ].join("\n"),
      ),
    ).toEqual([
      { title: "Relatório", options: ["Manda agora", "Espera a revisão"] },
      { title: "Backup", options: ["Liga", "Deixa desligado"] },
    ]);
  });

  it("splits nested options by their parent item", () => {
    expect(
      texts(
        [
          "**Decisões que aguardam você:**",
          "1. **Cor do botão**",
          '   - "Verde"',
          '   - "Azul"',
          "2. **Tamanho**",
          '   - "Grande"',
          '   - "Pequeno"',
        ].join("\n"),
      ),
    ).toEqual([
      { title: "Cor do botão", options: ["Verde", "Azul"] },
      { title: "Tamanho", options: ["Grande", "Pequeno"] },
    ]);
  });

  it("treats a list recommended as a whole as separate decisions", () => {
    expect(
      texts(
        '**Decisões que aguardam você:** recomendo as duas\n1. "Liga o aviso"\n2. "Troca o texto"',
      ),
    ).toEqual([
      { title: null, options: ["Liga o aviso"] },
      { title: null, options: ["Troca o texto"] },
    ]);
  });

  it("marks an answer with a blank as one to complete", () => {
    const [question] = parseDecisionQuestions(
      'Decisões que aguardam você:\n1. "Pode gastar até R$ ____"\n2. "Não gasta"',
    );
    expect(question?.options.map((option) => option.needsInput)).toEqual([true, false]);
  });

  it.each([
    ["no decision", "**Decisões que aguardam você:** Nenhuma"],
    ["no heading", '1. "Uma"\n2. "Outra"'],
    ["a quoted example", '```\nDecisões que aguardam você:\n1. "Exemplo"\n```'],
  ])("offers nothing for %s", (_, reply) => {
    expect(parseDecisionQuestions(reply)).toEqual([]);
  });
});

describe("parseDecisionQuestions, what must not be sent", () => {
  it("keeps the blank of an unquoted answer", () => {
    const [question] = parseDecisionQuestions(
      "Decisões que aguardam você:\n1. Pode gastar até R$ ____\n2. __Não__ gasta",
    );
    expect(question?.options).toMatchObject([
      { text: "Pode gastar até R$ ____", needsInput: true },
      { text: "Não gasta", needsInput: false },
    ]);
  });

  it("ignores a list that follows a closed section", () => {
    const steps = "\n\n### Como validar\n1. Abra as configurações\n2. Confira o histórico";
    expect(texts(`**Decisões que aguardam você:** Nenhuma.${steps}`)).toEqual([]);
    expect(texts(`**Decisões que aguardam você:** Nenhuma${steps}`)).toEqual([]);
    expect(texts(`**Decisões que aguardam você:**\nNenhuma.${steps}`)).toEqual([]);
    expect(texts(`**Decisões que aguardam você:**\n\n- Nenhuma${steps}`)).toEqual([]);
  });

  it("still reads the options after a remark that starts with the same word", () => {
    expect(
      texts('**Decisões que aguardam você:** nenhuma é urgente.\n1. "Sim, faz"\n2. "Não faz"'),
    ).toEqual([{ title: null, options: ["Sim, faz", "Não faz"] }]);
  });
});

describe("openDecisionPrompt", () => {
  const reply = {
    item: {
      type: "assistant_message",
      messageId: "reply",
      text: 'Decisões que aguardam você:\n1. "Sim, faz"\n2. "Não faz"',
      streaming: false,
    },
  };
  const tool = { item: { type: "command_execution" } };

  it("offers the last reply until the user answers", () => {
    expect(openDecisionPrompt([reply, tool])?.messageId).toBe("reply");
    expect(openDecisionPrompt([{ item: { ...reply.item, streaming: true } }])).toBeNull();
    expect(openDecisionPrompt([reply, { item: { type: "user_message" } }])).toBeNull();
  });

  it("waits for the whole text of a reply that arrived without it", () => {
    expect(openDecisionPrompt([{ item: { ...reply.item, textOmitted: true } }])).toBeNull();
  });

  it("returns the same object while other rows change", () => {
    expect(openDecisionPrompt([reply, tool])).toBe(openDecisionPrompt([tool, reply]));
  });

  it("lets a later reply without decisions replace an earlier one", () => {
    const closed = {
      item: { ...reply.item, messageId: "closed", text: "**Decisões que aguardam você:** Nenhuma" },
    };
    expect(openDecisionPrompt([reply, closed])).toBeNull();
  });
});

describe("composeDecisionAnswer", () => {
  const questions = parseDecisionQuestions(
    [
      "Decisões que aguardam você:",
      '1. Relatório. Sai às sextas: "Manda agora" ou "Espera"',
      '2. Aviso: "Liga" ou "Desliga"',
    ].join("\n"),
  );

  it("names each decision and leaves out the ones without an answer", () => {
    expect(isSingleDecision(questions)).toBe(false);
    expect(composeDecisionAnswer(questions, { 0: 0, 1: 1 })).toBe(
      "- Relatório: Manda agora\n- Aviso: Desliga",
    );
    expect(composeDecisionAnswer(questions, { 1: 0 })).toBe("Aviso: Liga");
    expect(composeDecisionAnswer(questions, {})).toBe("");
  });

  it("says no in words the agent can match to its own", () => {
    const [option] = parseDecisionQuestions('Decisões que aguardam você:\n1. "Liga o aviso"');
    expect(composeDecisionAnswer(option ? [option] : [], { 0: "declined" })).toBe(
      'Não: "Liga o aviso"',
    );
  });
});
