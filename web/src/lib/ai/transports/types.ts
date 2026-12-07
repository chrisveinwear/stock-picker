import type { ModelProfile } from "../models";

export type TransportRequest = {
  prompt: string;
  maxOutputTokens?: number;
  timeoutMs?: number;
  /** Streams text as it arrives (report generation). */
  emit?: (text: string) => void;
  /** Ask for JSON matching this schema where the transport supports it. */
  jsonSchema?: object;
  /** Shorter replies than this count as bad output. */
  minChars?: number;
};

export type TransportResult = {
  text: string;
  /** Model the provider reports it used, when it says. */
  model?: string | null;
  /** Token counts when the provider reports them. */
  usage?: { input: number; output: number };
};

/** Returns text or throws an AiError. */
export type TransportFn = (profile: ModelProfile, request: TransportRequest) => Promise<TransportResult>;
