import { createRoot } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { OAuthPage } from '@market/admin/oauth';
import { queryClient } from '@market/admin/api';

createRoot(document.getElementById('assistant-root')!).render(
  <QueryClientProvider client={queryClient}>
    <OAuthPage tenantName="Silverstreak" />
  </QueryClientProvider>,
);
