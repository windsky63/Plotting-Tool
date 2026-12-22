import fs from 'fs';
import path from 'path';
import {Linter} from 'eslint';

test('PDF viewer has no unresolved variables, including its rotation controls', () => {
  const source = fs.readFileSync(path.join(__dirname, 'PDFViewer.js'), 'utf8');
  const messages = new Linter().verify(source, {
    parserOptions: {ecmaVersion: 2022, sourceType: 'module', ecmaFeatures: {jsx: true}},
    env: {browser: true, node: true, es2021: true},
    rules: {'no-undef': 'error'},
  });
  expect(messages.map(({line, message}) => `${line}: ${message}`)).toEqual([]);
});
