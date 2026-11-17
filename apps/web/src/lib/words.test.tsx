import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const apiClient = vi.fn();
vi.mock('@/lib/api-client', () => ({ apiClient: (...args: unknown[]) => apiClient(...args) }));

import { T, URDU, setLanguage, useWords } from './words';

function page(settings: Record<string, unknown>, ui: React.ReactNode) {
  apiClient.mockResolvedValue({ settings });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

function Label({ phrase }: { phrase: string }) {
  return <span data-testid="label">{useWords().t(phrase)}</span>;
}

beforeEach(() => {
  apiClient.mockReset();
  window.localStorage.clear();
});

describe('words on screen (docs/32 section 2.9)', () => {
  it('English is the default, and a phrase reads as written', async () => {
    page({}, <Label phrase="Owner party" />);
    expect(screen.getByTestId('label')).toHaveTextContent('Owner party');
  });

  it('a store whose default is Urdu shows the Urdu word', async () => {
    page({ language: 'ur' }, <T>Owner party</T>);
    expect(await screen.findByText(URDU['Owner party']!)).toBeInTheDocument();
  });

  it('a phrase with no Urdu yet stays in English rather than going blank', async () => {
    page({ language: 'ur' }, <Label phrase="Some new label" />);
    await screen.findByTestId('label');
    expect(screen.getByTestId('label')).toHaveTextContent('Some new label');
  });

  it("a person's own choice wins over the store's default, and switches at once", async () => {
    page({ language: 'en' }, <Label phrase="Commodity" />);
    expect(screen.getByTestId('label')).toHaveTextContent('Commodity');
    act(() => setLanguage('ur'));
    expect(screen.getByTestId('label')).toHaveTextContent(URDU['Commodity']!);
    act(() => setLanguage('en'));
    expect(screen.getByTestId('label')).toHaveTextContent('Commodity');
  });

  it("the store's own word for a thing replaces it in either language", async () => {
    page({ language: 'ur', words: { Room: 'Chamber' } }, <Label phrase="Room" />);
    expect(await screen.findByText('Chamber')).toBeInTheDocument();
  });

  it('an empty own word changes nothing', async () => {
    page({ words: { Room: '' } }, <Label phrase="Room" />);
    await screen.findByTestId('label');
    expect(screen.getByTestId('label')).toHaveTextContent('Room');
  });

  it('works with no query provider at all', () => {
    render(<Label phrase="Quantity" />);
    expect(screen.getByTestId('label')).toHaveTextContent('Quantity');
  });
});
