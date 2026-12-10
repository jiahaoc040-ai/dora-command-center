/**
 * Who invoked a Rovo action. Order:
 *   1. GET /rest/api/3/myself as the user (scope read:jira-user): the identity
 *      comes from the platform's invocation token and cannot be forged.
 *   2. The function context (second handler argument): principal.accountId,
 *      then accountId.
 *   3. Nothing: the caller is unknown.
 * Never the payload: action inputs and payload.context can be shaped by the model.
 *
 * Diagnostic logging (key names only, no values) is kept until the demo.
 */
import api, { route } from '@forge/api';
import { contextAccountId, keyTree, type CallerSource } from '../domain/agentContext';

export interface Caller {
  accountId: string;
  source: CallerSource;
}

async function myselfAccountId(): Promise<{ accountId: string } | { error: string }> {
  try {
    const res = await api.asUser().requestJira(route`/rest/api/3/myself`, { headers: { Accept: 'application/json' } });
    if (!res.ok) return { error: `HTTP ${res.status}` };
    const me = (await res.json()) as { accountId?: unknown };
    return typeof me.accountId === 'string' && me.accountId.trim() !== ''
      ? { accountId: me.accountId }
      : { error: 'no accountId in response' };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

export async function resolveCaller(action: string, payload: unknown, context: unknown): Promise<Caller | null> {
  console.log(
    `${action}: context keys=[${keyTree(context)}] payload.context keys=[${keyTree(
      (payload as { context?: unknown } | null | undefined)?.context,
    )}]`,
  );
  const me = await myselfAccountId();
  if ('accountId' in me) {
    console.log(`${action}: caller source=myself`);
    return { accountId: me.accountId, source: 'myself' };
  }
  const fromContext = contextAccountId(context);
  if (fromContext) {
    console.log(`${action}: caller source=${fromContext.source} (myself failed: ${me.error})`);
    return fromContext;
  }
  console.log(`${action}: caller source=none (myself failed: ${me.error}; no accountId in context)`);
  return null;
}
