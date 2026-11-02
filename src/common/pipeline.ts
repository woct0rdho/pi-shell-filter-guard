// Shared pipeline/producer state used by both shell analyzers.

export type PipelineRisk = {
    risky: boolean;
    preserved?: boolean;
    name?: string;
};

export type ProducerInfo = {
    quick: boolean;
    quiet?: boolean;
    name?: string;
};
