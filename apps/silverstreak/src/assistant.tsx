import { createRoot } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { OAuthPage } from '../../admin/src/OAuthConsent';
import { queryClient } from '../../admin/src/api';

createRoot(document.getElementById('assistant-root')!).render(
  <QueryClientProvider client={queryClient}>
    <OAuthPage tenantName="Silverstreak" />
  </QueryClientProvider>,
);
