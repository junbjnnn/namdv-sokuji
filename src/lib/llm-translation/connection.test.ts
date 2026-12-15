import { describe, expect, it } from 'vitest';
import { chatCompletionsUrl, isCleartextRemoteKey, isLlmConnectionComplete, normalizeBaseUrl, originPattern } from './connection';

describe('the LLM API connection', () => {
  it('takes an http(s) base URL, trimmed and without trailing slashes', () => {
    expect(normalizeBaseUrl('  https://api.openai.com/v1/ ')).toBe('https://api.openai.com/v1');
    expect(normalizeBaseUrl('http://localhost:11434/v1')).toBe('http://localhost:11434/v1');
  });

  it('refuses what is not an http(s) URL, or carries a query', () => {
    expect(normalizeBaseUrl('')).toBeNull();
    expect(normalizeBaseUrl('api.openai.com/v1')).toBeNull();
    expect(normalizeBaseUrl('ftp://example.com')).toBeNull();
    expect(normalizeBaseUrl('https://example.com/v1?key=x')).toBeNull();
  });

  it('is complete with a base URL and a model; the key is optional', () => {
    expect(isLlmConnectionComplete({ baseUrl: 'http://localhost:1234/v1', model: 'qwen3', apiKey: '' })).toBe(true);
    expect(isLlmConnectionComplete({ baseUrl: 'http://localhost:1234/v1', model: '  ', apiKey: 'k' })).toBe(false);
    expect(isLlmConnectionComplete({ baseUrl: 'nope', model: 'm', apiKey: 'k' })).toBe(false);
  });

  it('appends /chat/completions unless the URL already names it', () => {
    expect(chatCompletionsUrl('https://openrouter.ai/api/v1/')).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(chatCompletionsUrl('https://api.groq.com/openai/v1/chat/completions')).toBe('https://api.groq.com/openai/v1/chat/completions');
  });

  it("asks the extension for the URL's host, any port", () => {
    expect(originPattern('https://api.openai.com/v1')).toBe('https://api.openai.com/*');
    expect(originPattern('http://localhost:11434/v1')).toBe('http://localhost/*');
    expect(originPattern('bad')).toBeNull();
  });

  it('flags a non-empty API key sent over plain http:// off localhost', () => {
    expect(isCleartextRemoteKey({ baseUrl: 'http://192.168.1.50:8000/v1', model: 'qwen', apiKey: 'secret' })).toBe(true);
    expect(isCleartextRemoteKey({ baseUrl: 'http://192.168.1.50:8000/v1', model: 'qwen', apiKey: '' })).toBe(false);
    expect(isCleartextRemoteKey({ baseUrl: 'http://localhost:11434/v1', model: 'qwen', apiKey: 'secret' })).toBe(false);
    expect(isCleartextRemoteKey({ baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen', apiKey: 'secret' })).toBe(false);
    expect(isCleartextRemoteKey({ baseUrl: 'http://[::1]:11434/v1', model: 'qwen', apiKey: 'secret' })).toBe(false);
    expect(isCleartextRemoteKey({ baseUrl: 'https://192.168.1.50:8000/v1', model: 'qwen', apiKey: 'secret' })).toBe(false);
  });
});
