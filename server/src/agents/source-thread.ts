// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { AsyncLocalStorage } from "node:async_hooks";
import type { TurnRunner } from "@openbot/toolkit/run-turn";

const source = new AsyncLocalStorage<string>();

/** Le fil d'origine est établi par le serveur. Un sous-agent conserve celui du parent. */
export function sourceThreadId(): string | undefined {
  return source.getStore();
}
export function withSourceThread<T>(
  threadId: string | undefined,
  run: () => T,
): T {
  return threadId && !source.getStore() ? source.run(threadId, run) : run();
}
export function runInSourceThread(run: TurnRunner): TurnRunner {
  return (input) => withSourceThread(input.threadId, () => run(input));
}
