import fs from 'fs';
import path from 'path';
import { parse } from '@babel/parser';

// Existing orchestration regressions execute real handlers with controlled I/O.
// Follow the application's workspace hook imports so those tests keep finding
// the implementation in its owning module when a feature moves out of App.js.
export function readWorkspaceAppAst() {
  const appFile = path.join(__dirname, '../App.js');
  const parseFile = file => parse(fs.readFileSync(file, 'utf8'), {
    sourceType: 'module', plugins: ['jsx'],
  });
  const ast = parseFile(appFile);
  const app = ast.program.body.find(node => node.type === 'FunctionDeclaration' && node.id.name === 'AppContent');
  for (const node of ast.program.body) {
    if (node.type !== 'ImportDeclaration' || !node.source.value.startsWith('./hooks/workspace/')) continue;
    const hookAst = parseFile(path.resolve(path.dirname(appFile), `${node.source.value}.js`));
    const hook = hookAst.program.body.find(item => item.type === 'ExportDefaultDeclaration')?.declaration;
    if (hook?.type === 'FunctionDeclaration') {
      app.body.body.push(...hook.body.body.filter(statement => statement.type !== 'ReturnStatement'));
    }
  }
  return ast;
}
