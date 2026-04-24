import { env } from '$env/dynamic/private';
import type { Handle } from '@sveltejs/kit';

const SESSION_COOKIE = 'ob_session';
const MCP_KEY = env.MCP_KEY;

export const handle: Handle = async ({ event, resolve }) => {
	const cookie = event.cookies.get(SESSION_COOKIE);
	event.locals.user = cookie === MCP_KEY ? { authenticated: true } : null;
	return resolve(event);
};
