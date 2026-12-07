/**
 * Remove reasoning from a reply. Returns "" when the model is still mid-thought
 * (an unclosed <think> block) so callers report an unfinished reply.
 * Text before a lone </think> is a thought whose opening tag was in the prompt.
 */
export function stripThinking(text: string) {
  const closed = text.replace(/<think>[\s\S]*?<\/think>/g, "");
  const answer = closed.split("</think>").at(-1)!.trim();
  return answer.includes("<think>") ? "" : answer;
}
