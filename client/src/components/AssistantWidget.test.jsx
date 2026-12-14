import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AssistantWidget from './AssistantWidget.jsx';

describe('Civic Pulse AI widget', () => {
  beforeEach(() => {
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({
      assistant: 'Civic Pulse AI',
      reply: 'The live database currently shows 2 your reports.',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  });

  it('shows its creator identity and sends questions to the live assistant endpoint', async () => {
    render(<AssistantWidget />);
    fireEvent.click(screen.getByRole('button', { name: 'Ask Civic Pulse AI' }));
    expect(screen.getByText(/created by Monishar Kar Tithi and her engineering team/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Ask Civic Pulse AI'), { target: { value: 'How many reports do I have?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith('/api/assistant/chat', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ message: 'How many reports do I have?' }),
    })));
    expect(await screen.findByText('The live database currently shows 2 your reports.')).toBeInTheDocument();
  });
});
