'use client';

import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NuqsAdapter } from 'nuqs/adapters/next/app';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Toaster } from '@/components/ui/sonner';
import { PageMetaProvider } from '@/components/layout/page-meta';
import { CommandPaletteProvider } from '@/components/layout/command-palette';
import { AssistantProvider } from '@/components/assistant/assistant-provider';
import { ConfirmDialogProvider } from '@/components/form/confirm-dialog';
import { NumberLocaleProvider } from '@/components/layout/number-locale-provider';

export function Providers({ children }: { children: React.ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 30_000,
            refetchOnWindowFocus: false,
          },
        },
      }),
  );

  return (
    <QueryClientProvider client={client}>
      <NumberLocaleProvider>
        <NuqsAdapter>
          <TooltipProvider delayDuration={200}>
            <PageMetaProvider>
              <ConfirmDialogProvider>
                <CommandPaletteProvider>
                  <AssistantProvider>{children}</AssistantProvider>
                  <Toaster richColors position="top-right" />
                </CommandPaletteProvider>
              </ConfirmDialogProvider>
            </PageMetaProvider>
          </TooltipProvider>
        </NuqsAdapter>
      </NumberLocaleProvider>
    </QueryClientProvider>
  );
}
