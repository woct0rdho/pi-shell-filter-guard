export type TokenBase = {
    start: number;
    end: number;
    raw: string;
};

export type WordToken = TokenBase & {
    kind: "word";
    value: string;
    quoted: boolean;
};

export type OperatorToken = TokenBase & {
    kind: "op";
    value: string;
};

export type RedirectToken = TokenBase & {
    kind: "redirect";
    op: string;
    fd?: string;
    target: string;
    targetQuoted: boolean;
    duplication: boolean;
};

export type Token = WordToken | OperatorToken | RedirectToken;

export type Subcommand = {
    content: string;
    source: string;
    start: number;
};

export type Stage = {
    tokens: Token[];
    pipedInput: boolean;
    snippet: string;
};

export type Word = {
    value: string;
    raw: string;
    quoted: boolean;
};
