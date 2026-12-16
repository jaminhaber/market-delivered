import type { APIRoute } from 'astro';
import { proxyTenantOAuth } from '../../../../../../server/tenant-oauth';
export const ALL: APIRoute = proxyTenantOAuth;
