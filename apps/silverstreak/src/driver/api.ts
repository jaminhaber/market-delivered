import { createTRPCClient, httpBatchLink } from '@trpc/client';
import { createTRPCOptionsProxy } from '@trpc/tanstack-react-query';
import { QueryClient } from '@tanstack/react-query';
import type { AppRouter } from '@market/api/router';
import type { DriverScenario } from '../preview/mode';

export const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000, retry: 1 } },
});
const scenario = import.meta.env.DEV
  ? (document.getElementById('driver-root')?.dataset.previewScenario as
      DriverScenario | undefined)
  : undefined;

export const rpc = createTRPCClient<AppRouter>({
  links: [
    httpBatchLink({
      url: '/trpc',
      ...(scenario && {
        fetch: async (url, options) => {
          const { mockDriverFetch } = await import('../preview/driver');
          return mockDriverFetch(scenario, url, options?.method);
        },
      }),
    }),
  ],
});
export const api = createTRPCOptionsProxy<AppRouter>({
  client: rpc,
  queryClient,
});
