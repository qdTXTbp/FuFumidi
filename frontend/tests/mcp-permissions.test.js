import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'vue/compiler-sfc';

// Check the actual control and its ancestors in each component. Matching
// translated captions alone is insufficient for consent and path fields.
function controls(file) {
  const src = readFileSync(new URL('../src/' + file + '.vue', import.meta.url), 'utf8');
  const { descriptor, errors } = parse(src, { filename: file + '.vue' });
  assert.deepEqual(errors, []);
  const bindings = new Map();
  function visit(node, inherited) {
    const protectedTree = inherited || !!node.props?.some(p => p.name === 'data-mcp-sensitive');
    for (const prop of node.props || []) {
      const target = prop.name === 'model' || (prop.name === 'on' && prop.arg?.content === 'click');
      if (target && prop.exp?.content) {
        const key = prop.exp.content;
        const values = bindings.get(key) || [];
        values.push(protectedTree);
        bindings.set(key, values);
      }
    }
    for (const child of node.children || []) visit(child, protectedTree);
  }
  visit(descriptor.template.ast, false);
  return (names, expected = true) => {
    for (const name of names) {
      const rows = bindings.get(name);
      assert.ok(rows?.length, file + ' is missing ' + name);
      assert.ok(rows.every(row => row === expected), file + ' unexpected MCP scope for ' + name);
    }
  };
}

test('local terms, publication rights and sending prompts cannot be approved by MCP', () => {
  controls('views/ViewCover')(['authorized']);
  controls('views/ViewDialogue')(['consent']);
  controls('components/AiStudio')(['confirmed']);
  controls('components/creation/PublicationPanel')(['o.allow']);
  controls('components/rhythm/RhythmExport')(['rights', 'submit']);
  controls('components/rhythm/RhythmSubmit')(['form.allowMirror', 'form.rights', "run('publish')"]);
  controls('components/rhythm/RhythmThemes')(['draft.license']);
});

test('credentials, executables, settings and raw destinations are distinct from normal resources', () => {
  controls('components/AiProviderSettings')(['d.command', 'd.endpoint', 'd.key']);
  controls('components/XmlBatchExport')(['dir', 'saveAsDefault']);
  controls('components/ExportChain')(["scan('pickPython')", "scan('pickFile')"]);
  controls('views/ViewConvert')(['quickVst3Render', 'enqueueVst3']);
  const resources = controls('views/ViewResources');
  resources(['enginePath', 'importConfig', 'exportConfig', 'exportDiag', "selectRc('plugins')"]);
  resources(["selectRc('model')", "selectRc('soundfonts')", 'verifyLibrary'], false);
});
