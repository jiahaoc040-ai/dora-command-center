/**
 * BROWSE_PROJECTS of the invoking user on an issue, with the Authorize API
 * (authorize().onJira -> POST /rest/api/3/permissions/check, scope
 * read:permission:jira; https://developer.atlassian.com/platform/forge/runtime-reference/authorize-api/).
 * The issue id is read as the app; an issue that does not exist gives false,
 * the same answer as one the user cannot see. Any error gives false (fail closed).
 */
import api, { authorize, route } from '@forge/api';

export async function userCanBrowse(issueKey: string): Promise<boolean> {
  const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}?fields=project`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) return false;
  const { id } = (await res.json()) as { id: string };
  const result = await authorize().onJira([{ permissions: ['BROWSE_PROJECTS'], issues: [id] }]);
  return result.some((r) => r.permission === 'BROWSE_PROJECTS' && (r.issues ?? []).map(String).includes(String(id)));
}
