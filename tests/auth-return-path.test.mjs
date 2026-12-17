import {test} from 'node:test';
import assert from 'node:assert/strict';
import {authReturnPath} from '../src/lib/authReturnPath.ts';
test('Launch return paths preserve MCP and submission destinations',()=>{
  assert.equal(authReturnPath('/mcp'),'/mcp');
  assert.equal(authReturnPath('/submit?draft=abc&step=4'),'/submit?draft=abc&step=4');
  assert.equal(authReturnPath('/mcp?name=My%20client'),'/mcp?name=My%20client');
});
test('external, protocol-relative, backslash and control-character redirects are rejected',()=>{
  for(const path of [null,'','https://evil.test','//evil.test','/\\evil.test','javascript:alert(1)','/mcp\n//evil.test'])assert.equal(authReturnPath(path),null);
});
