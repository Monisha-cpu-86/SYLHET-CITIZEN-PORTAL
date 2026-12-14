import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AssistantWidget from './AssistantWidget.jsx';

function responseStream(frames) {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({
    start(controller) {
      frames.forEach((frame) => controller.enqueue(encoder.encode(`${JSON.stringify(frame)}\n`)));
      controller.close();
    },
  }), { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } });
}

describe('Civic Pulse AI widget', () => {
  beforeEach(() => {
    globalThis.fetch = vi.fn(async () => responseStream([
      { token: 'The live database ' },
      { token: 'currently shows 2 of your reports.' },
      { done: true },
    ]));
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
    expect(await screen.findByText('The live database currently shows 2 of your reports.')).toBeInTheDocument();
  });

  it('renders tokens as they arrive before the response stream closes', async () => {
    let streamController;
    globalThis.fetch = vi.fn(async () => new Response(new ReadableStream({
      start(controller) {
        streamController = controller;
      },
    }), { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } }));
    render(<AssistantWidget />);
    fireEvent.click(screen.getByRole('button', { name: 'Ask Civic Pulse AI' }));
    fireEvent.change(screen.getByLabelText('Ask Civic Pulse AI'), { target: { value: 'How is the report going?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(streamController).toBeDefined());
    const encoder = new TextEncoder();
    streamController.enqueue(encoder.encode('{"token":"A thoughtful answer"}\n'));
    expect(await screen.findByText('A thoughtful answer')).toBeInTheDocument();
    streamController.enqueue(encoder.encode('{"token":" is arriving."}\n'));
    expect(await screen.findByText('A thoughtful answer is arriving.')).toBeInTheDocument();
    streamController.enqueue(encoder.encode('{"done":true}\n'));
    streamController.close();
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
  });

  it('accepts a legacy JSON reply during a rolling server deployment', async () => {
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({
      reply: 'The current server has two reports.',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    render(<AssistantWidget />);
    fireEvent.click(screen.getByRole('button', { name: 'Ask Civic Pulse AI' }));
    fireEvent.change(screen.getByLabelText('Ask Civic Pulse AI'), { target: { value: 'How many reports?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    expect(await screen.findByText('The current server has two reports.')).toBeInTheDocument();
  });
});
