import { expect, it } from 'vitest';
import { format } from 'node:url';
import { definitionHref } from '../src/components/definition-href';

it('builds local definition links and preserves project IDs as one query value', () => {
  const link = definitionHref('agent', 'demo-reviewer', 'project-1');
  expect(link.pathname).toBe('/agents/demo-reviewer');
  expect(new URL(format(link), 'http://127.0.0.1').searchParams.get('project')).toBe('project-1');
  expect(definitionHref('skill', 'demo-skill')).toEqual({ pathname: '/skills/demo-skill', query: undefined });
});

it('does not interpret untrusted identifiers as HTML, route delimiters or extra query fields', () => {
  const id = '<img src=x onerror=alert(1)>/../?x=#';
  const project = '\"><svg onload=alert(1)>&injected=true#fragment';
  const href = format(definitionHref('agent', id, project));
  const url = new URL(href, 'http://127.0.0.1');
  expect(url.origin).toBe('http://127.0.0.1');
  expect(url.pathname).toBe('/agents/' + encodeURIComponent(id));
  expect(url.searchParams.get('project')).toBe(project);
  expect([...url.searchParams.keys()]).toEqual(['project']);
  expect(url.hash).toBe('');
  expect(href).not.toMatch(/[<>\"]/);
});
