import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildAssistantReply,
  createOpenRouterClient,
  CIVIC_PULSE_AI_SYSTEM_PROMPT,
} from '../src/services/assistant.js';

const emptyContext = {
  stats: { total: 0, inProgress: 0, resolved: 0 },
  categories: [],
  wards: [],
  statuses: [],
  reports: [],
};

function streamingResponse(tokens, { complete = true } = {}) {
  const encoder = new TextEncoder();
  const frames = tokens.map((token) => `data: ${JSON.stringify({
    choices: [{ delta: { content: token } }],
  })}\n\n`).join('') + (complete ? 'data: [DONE]\n\n' : '');
  const bytes = encoder.encode(frames);
  const midpoint = Math.floor(bytes.length / 2);
  return new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.slice(0, midpoint));
      controller.enqueue(bytes.slice(midpoint));
      controller.close();
    },
  }), { headers: { 'Content-Type': 'text/event-stream' } });
}

test('Civic Pulse AI identity and verified app guidance are available without database assumptions', () => {
  assert.match(CIVIC_PULSE_AI_SYSTEM_PROMPT, /Monishar Kar Tithi and her engineering team/);
  assert.match(CIVIC_PULSE_AI_SYSTEM_PROMPT, /Never invent report details/);
  assert.match(buildAssistantReply('How do I submit a report?', emptyContext), /choose a category and ward/);
});

test('assistant uses supplied live counts and states clearly when context has no answer', () => {
  const context = {
    ...emptyContext,
    stats: { total: 3, inProgress: 2, resolved: 1 },
    statuses: [{ name: 'submitted', value: 1 }, { name: 'in_progress', value: 2 }],
    categories: [{ name: 'Roads', value: 2 }],
    wards: [{ name: 'Ward 1', value: 2 }],
  };
  assert.match(buildAssistantReply('How many reports do I have?', context), /currently shows 3 your reports/);
  assert.match(buildAssistantReply('How many Roads reports?', context), /currently shows 2 Roads reports/);
  assert.match(buildAssistantReply('What are the bridge repair instructions?', context), /couldn't find that information in the live database/);
  assert.match(buildAssistantReply('How many reports are in the database?', {
    ...context,
    audience: 'staff',
  }), /currently shows 3 reports/);
});

test('assistant summarizes only the report records included in its authorized context', () => {
  const context = {
    ...emptyContext,
    reports: [{
      report_code: 'SCC-2026-000001',
      type: 'Roads',
      ward: 'Ward 1',
      status: 'in_progress',
      public_response: 'A team will inspect the road.',
    }],
  };
  const reply = buildAssistantReply('Tell me about pothole repairs', context);
  assert.match(reply, /SCC-2026-000001/);
  assert.match(reply, /A team will inspect the road/);
  assert.doesNotMatch(reply, /citizen@example\.com/);
});

test('OpenRouter discovers current free text models, cascades failures, and sends only safe context', async () => {
  const calls = [];
  const freeModel = (id, created) => ({
    id,
    created,
    pricing: { prompt: '0', completion: '0' },
    architecture: { output_modalities: ['text'] },
    endpoints: ['/api/v1/chat/completions'],
  });
  const client = createOpenRouterClient({
    apiKey: 'test-key',
    modelsUrl: 'https://models.test',
    chatUrl: 'https://chat.test',
    fetchImpl: async (url, options) => {
      if (url === 'https://models.test') {
        return {
          ok: true,
          json: async () => ({
            data: [
              { ...freeModel('newest:free', 9) },
              { ...freeModel('deepseek/current:free', 1) },
              { ...freeModel('nvidia/nemotron-3-nano:free', 3) },
              { ...freeModel('nvidia/nemotron-3-lightning:free', 2) },
              { ...freeModel('paid/model', 4), pricing: { prompt: '1', completion: '1' } },
            ],
          }),
        };
      }
      const request = JSON.parse(options.body);
      calls.push(request);
      assert.equal(request.stream, true);
      if (request.model === 'deepseek/current:free') return { ok: false, status: 503 };
      return streamingResponse(['There are ', 'two Roads reports.']);
    },
  });
  const context = {
    ...emptyContext,
    categories: [{ name: 'Roads', value: 2 }],
    reports: [{
      report_code: 'PRIVATE-REPORT-ID',
      type: 'Roads',
      ward: 'Ward 1',
      status: 'open',
      description: 'Private report description',
      public_response: 'Private citizen response',
      internal_notes: 'Staff-only note',
    }],
  };
  const streamedTokens = [];

  const result = await client.streamReply(
    'How many Roads reports?',
    context,
    (token) => streamedTokens.push(token),
  );

  assert.equal(streamedTokens.join(''), 'There are two Roads reports.');
  assert.equal(result.model, 'nvidia/nemotron-3-nano:free');
  assert.deepEqual(calls.map((request) => request.model), [
    'deepseek/current:free',
    'nvidia/nemotron-3-nano:free',
  ]);
  const modelContext = calls[0].messages[1].content;
  assert.match(modelContext, /"name":"Roads"/);
  assert.match(modelContext, /To report an issue/);
  assert.doesNotMatch(modelContext, /PRIVATE-REPORT-ID|Private report description|Private citizen response|Staff-only note/);
});

test('OpenRouter reports when the free model cascade is exhausted', async () => {
  const attemptedModels = [];
  const client = createOpenRouterClient({
    apiKey: 'test-key',
    modelsUrl: 'https://models.test',
    chatUrl: 'https://chat.test',
    fetchImpl: async (url, options) => {
      if (url === 'https://models.test') {
        return {
          ok: true,
          json: async () => ({
            data: [
              'deepseek/current:free',
              'nvidia/nemotron-3-nano:free',
              'nvidia/nemotron-3-lightning:free',
              'newest/other:free',
            ].map((id, created) => ({
              id,
              created,
              pricing: { prompt: '0', completion: '0' },
              architecture: { output_modalities: ['text'] },
              endpoints: ['/api/v1/chat/completions'],
            })),
          }),
        };
      }
      attemptedModels.push(JSON.parse(options.body).model);
      return { ok: false, status: 503 };
    },
  });

  const result = await client.streamReply('How many reports?', emptyContext, () => {});

  assert.equal(result.model, null);
  assert.equal(attemptedModels.length, 4);
  assert.match(result.error, /newest\/other:free: HTTP 503/);
});

test('OpenRouter resets a partial stream before trying the next free model', async () => {
  let chatAttempt = 0;
  const client = createOpenRouterClient({
    apiKey: 'test-key',
    modelsUrl: 'https://models.test',
    chatUrl: 'https://chat.test',
    fetchImpl: async (url) => {
      if (url === 'https://models.test') {
        return {
          ok: true,
          json: async () => ({
            data: [
              'deepseek/current:free',
              'nvidia/nemotron-3-nano:free',
            ].map((id, created) => ({
              id,
              created,
              pricing: { prompt: '0', completion: '0' },
              architecture: { output_modalities: ['text'] },
              endpoints: ['/api/v1/chat/completions'],
            })),
          }),
        };
      }
      chatAttempt += 1;
      return chatAttempt === 1
        ? streamingResponse(['An incomplete answer'], { complete: false })
        : streamingResponse(['Here is the complete answer.']);
    },
  });
  let reply = '';
  let resetCount = 0;

  const result = await client.streamReply(
    'What is the current report status?',
    emptyContext,
    (token) => { reply += token; },
    () => { reply = ''; resetCount += 1; },
  );

  assert.equal(result.model, 'nvidia/nemotron-3-nano:free');
  assert.equal(reply, 'Here is the complete answer.');
  assert.equal(resetCount, 1);
});
