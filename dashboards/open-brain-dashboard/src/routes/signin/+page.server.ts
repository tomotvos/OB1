import { redirect, json } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import type { RequestHandler, ServerLoad } from '@sveltejs/kit';

const SESSION_COOKIE = 'ob_session';

export const load: ServerLoad = async ({ locals }) => {
	if (locals.user) throw redirect(302, '/');
	return {};
};

export const POST: RequestHandler = async ({ request, cookies }) => {
	const { key } = await request.json() as { key: string };
	if (!key || key !== env.MCP_KEY) {
		return json({ error: 'Invalid access key' }, { status: 401 });
	}
	cookies.set(SESSION_COOKIE, key, {
		path: '/',
		httpOnly: true,
		sameSite: 'strict',
		maxAge: 60 * 60 * 24,
	});
	return json({ ok: true });
};
