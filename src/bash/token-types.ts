export type TokenBase = {
    start: number;
    end: number;
    raw: string;
};

export type WordToken = TokenBase & {
    kind: "word";
    value: string;
};

export type OperatorToken = TokenBase & {
    kind: "op";
    value: string;
};

export type RedirectToken = TokenBase & {
    kind: "redirect";
    op: string;
    fd?: number;
    target?: string;
    targetRaw?: string;
    heredoc?: boolean;
    heredocBody?: string;
    heredocQuoted?: boolean;
};

export type Token = WordToken | OperatorToken | RedirectToken;

export type Stage = {
    tokens: Token[];
    pipedInput: boolean;
    start: number;
    end: number;
    snippet: string;
};

export type Word = {
    value: string;
    raw: string;
};
