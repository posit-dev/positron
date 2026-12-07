/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { assertReturnsDefined } from '../../../../../base/common/types.js';
import { ensureNoLeakedDisposables } from '../../../../../test/vitest/vitestUtils.js';
import { kernelToLanguageId, parseQuarto } from '../../common/quartoParser.js';
import { QuartoCodeBlock, QuartoNodeType, QuartoRawBlock } from '../../common/quartoTypes.js';

describe('parseQuartoDocument', () => {

	ensureNoLeakedDisposables();

	describe('Empty and minimal documents', () => {
		it('empty string returns no blocks', () => {
			const result = parseQuarto('');
			expect(result.blocks.length).toBe(0);
			expect(result.frontmatter).toBe(undefined);
		});

		it('markdown-only document returns no blocks', () => {
			// NOTE: markdown blocks are not currently supported
			const result = parseQuarto('# Hello\n\nSome text here.\n');
			expect(result.blocks.length).toBe(0);
			expect(result.frontmatter).toBe(undefined);
		});

		it('frontmatter-only document returns no blocks', () => {
			const result = parseQuarto('---\ntitle: Test\n---\n');
			expect(result.blocks.length).toBe(0);
			const frontmatter = assertReturnsDefined(result.frontmatter);
			expect(frontmatter.rawContent).toBe('---\ntitle: Test\n---');
		});
	});

	describe('Frontmatter', () => {
		it('extracts raw frontmatter content including delimiters', () => {
			const content = '---\ntitle: Test\nauthor: Someone\n---\n\nBody text.';
			const result = parseQuarto(content);
			const frontmatter = assertReturnsDefined(result.frontmatter);
			expect(frontmatter.rawContent).toBe('---\ntitle: Test\nauthor: Someone\n---');
		});

		it('extracts simple jupyter kernel', () => {
			const content = '---\njupyter: python3\n---\n';
			const result = parseQuarto(content);
			const frontmatter = assertReturnsDefined(result.frontmatter);
			expect(frontmatter.jupyterKernel).toBe('python3');
		});

		it('extracts complex jupyter kernel', () => {
			const content = '---\njupyter:\n  kernelspec:\n    name: ir\n---\n';
			const result = parseQuarto(content);
			const frontmatter = assertReturnsDefined(result.frontmatter);
			expect(frontmatter.jupyterKernel).toBe('ir');
		});

		it('location is correct', () => {
			const content = '---\ntitle: Test\n---\n\n```{python}\nx = 1\n```\n';
			const result = parseQuarto(content);
			const frontmatter = assertReturnsDefined(result.frontmatter);
			expect(frontmatter.location).toEqual({ begin: { line: 0 }, end: { line: 2 } });
		});

		it('reads the declared engine as Quarto does: engine, else a knitr or jupyter key', () => {
			const knitrEngine = (yaml: string) => assertReturnsDefined(parseQuarto(`---\n${yaml}\n---\n`).frontmatter).knitrEngine;
			expect([
				knitrEngine('engine: knitr'),
				knitrEngine('engine: jupyter'),
				knitrEngine('engine: markdown\nknitr: true'),
				knitrEngine('knitr:\n  opts_chunk:\n    echo: false'),
				knitrEngine('jupyter:\n  jupytext: {}'),
				knitrEngine('title: Test'),
			]).toEqual([true, false, false, true, false, undefined]);
		});

		it('declares no engine in frontmatter with YAML errors, as the Quarto extension reads it', () => {
			const knitrEngine = (yaml: string) => assertReturnsDefined(parseQuarto(`---\n${yaml}\n---\n`).frontmatter).knitrEngine;
			expect([
				knitrEngine('engine: knitr\nengine: jupyter'),
				knitrEngine('title: x\n  bad: y\nknitr: 1'),
			]).toEqual([undefined, undefined]);
		});

		it('frontmatter with no jupyter key has no kernel', () => {
			const content = '---\ntitle: Test\nformat: html\n---\n';
			const result = parseQuarto(content);
			const frontmatter = assertReturnsDefined(result.frontmatter);
			expect(frontmatter.jupyterKernel).toBe(undefined);
		});
	});

	describe('figure defaults', () => {
		const fd = (yaml: string) => parseQuarto(`---\n${yaml}\n---\n`).frontmatter?.figureDefaults;

		it('reads the top level', () => expect(fd('fig-width: 3\nfig-height: 2')).toEqual({ 'fig-width': 3, 'fig-height': 2 }));
		it('execute beats top level', () => expect(fd('fig-width: 4\nexecute:\n  fig-width: 3')).toEqual({ 'fig-width': 3 }));
		it('format block beats execute', () => expect(fd('execute:\n  fig-width: 3\nformat:\n  html:\n    fig-width: 6')).toEqual({ 'fig-width': 6 }));
		it('format block beats top level', () => expect(fd('fig-width: 4\nformat:\n  html:\n    fig-width: 3')).toEqual({ 'fig-width': 3 }));
		it('resolves each dimension on its own', () => expect(fd('fig-height: 4\nformat:\n  html:\n    fig-width: 8')).toEqual({ 'fig-width': 8, 'fig-height': 4 }));
		it('reads only the first format', () => expect(fd('format:\n  pdf:\n    fig-width: 2\n  html:\n    fig-width: 9')).toEqual({ 'fig-width': 2 }));
		it.each(['format: html', 'format:\n  html: default', 'format:\n  - html\n  - pdf'])('ignores non-map format %#', yaml =>
			expect(fd(`fig-width: 5\n${yaml}`)).toEqual({ 'fig-width': 5 }));
		it('converts like cell options', () => expect(fd('fig-width: "6"\nfig-height: 6.5')).toEqual({ 'fig-width': 6, 'fig-height': 6.5 }));
		it('keeps non-numbers and zero for the merge to judge', () => expect(fd('fig-width: auto\nfig-height: 0')).toEqual({ 'fig-width': 'auto', 'fig-height': 0 }));
		it('a non-number format value hides the top level', () => expect(fd('fig-width: 6\nformat:\n  html:\n    fig-width: auto')).toEqual({ 'fig-width': 'auto' }));
		it('ignores an empty value, so a lower level applies', () => expect(fd('fig-width: 6\nformat:\n  html:\n    fig-width:')).toEqual({ 'fig-width': 6 }));
		it('ignores a null value', () => expect(fd('fig-width: 6\nexecute:\n  fig-width: ~')).toEqual({ 'fig-width': 6 }));
		it('is undefined when the only sizes are empty', () => expect(fd('fig-width:\nfig-height:')).toBeUndefined());
		it('still reads defaults when jupyter is declared', () => expect(fd('jupyter: python3\nfig-width: 5')).toEqual({ 'fig-width': 5 }));
		it('is undefined without the keys', () => expect(fd('title: x')).toBeUndefined());
		it('an empty key elsewhere keeps the defaults', () => expect(fd('subtitle:\nfig-width: 5')).toEqual({ 'fig-width': 5 }));
		it('is undefined when the YAML has errors', () => expect(fd('fig-width: 5\nfig-width: 6')).toBeUndefined());
	});

	describe('kernelToLanguageId', () => {
		it('maps python3 to python', () => {
			expect(kernelToLanguageId('python3')).toBe('python');
		});

		it('maps ir to r', () => {
			expect(kernelToLanguageId('ir')).toBe('r');
		});

		it('maps ggsql kernels to ggsql', () => {
			expect(kernelToLanguageId('ggsql')).toBe('ggsql');
		});

		it('maps ark to r', () => {
			expect(kernelToLanguageId('ark')).toBe('r');
		});

		it('maps r to r', () => {
			expect(kernelToLanguageId('r')).toBe('r');
		});

		it('returns undefined for unknown kernel', () => {
			expect(kernelToLanguageId('unknown')).toBe(undefined);
		});
	});

	describe('Code blocks', () => {
		it('parses a single code block', () => {
			const content = '```{python}\nx = 1\n```\n';
			const result = parseQuarto(content);
			expect(result.blocks.length).toBe(1);
			const block = result.blocks[0] as QuartoCodeBlock;
			expect(block.type).toBe(QuartoNodeType.CodeBlock);
			expect(block.language).toBe('python');
			expect(block.location.begin.line).toBe(0);
			expect(block.location.end.line).toBe(2);
			expect(block.content).toBe('x = 1');
		});

		it('parses multiple code blocks', () => {
			const content = '```{python}\nx = 1\n```\n\n```{r}\ny <- 2\n```\n';
			const result = parseQuarto(content);
			expect(result.blocks.length).toBe(2);

			const block0 = result.blocks[0] as QuartoCodeBlock;
			expect(block0.type).toBe(QuartoNodeType.CodeBlock);
			expect(block0.language).toBe('python');

			const block1 = result.blocks[1] as QuartoCodeBlock;
			expect(block1.type).toBe(QuartoNodeType.CodeBlock);
			expect(block1.language).toBe('r');
		});

		it('language is lowercased', () => {
			const content = '```{Python}\nx = 1\n```\n';
			const result = parseQuarto(content);
			const block = result.blocks[0] as QuartoCodeBlock;
			expect(block.language).toBe('python');
		});

		it('multiline code block has correct line numbers', () => {
			const content = 'Some text\n\n```{python}\nline1\nline2\nline3\n```\n';
			const result = parseQuarto(content);
			expect(result.blocks.length).toBe(1);
			const block = result.blocks[0] as QuartoCodeBlock;
			expect(block.location.begin.line).toBe(2);
			expect(block.location.end.line).toBe(6);
			expect(block.content).toBe('line1\nline2\nline3');
		});

		it('empty code block has empty content', () => {
			const content = '```{python}\n```\n';
			const result = parseQuarto(content);
			expect(result.blocks.length).toBe(1);
			const block = result.blocks[0] as QuartoCodeBlock;
			expect(block.location.begin.line).toBe(0);
			expect(block.location.end.line).toBe(1);
			expect(block.content).toBe('');
		});

		it('code block after frontmatter has correct line numbers', () => {
			const content = '---\ntitle: Test\n---\n\n```{python}\nx = 1\n```\n';
			const result = parseQuarto(content);
			expect(result.blocks.length).toBe(1);
			const block = result.blocks[0] as QuartoCodeBlock;
			expect(block.location.begin.line).toBe(4);
			expect(block.location.end.line).toBe(6);
		});
	});

	describe('Options and labels', () => {
		it('extracts options string', () => {
			const content = '```{python echo=FALSE, eval=TRUE}\nx = 1\n```\n';
			const result = parseQuarto(content);
			const block = result.blocks[0] as QuartoCodeBlock;
			expect(block.options).toBe('echo=FALSE, eval=TRUE');
		});

		it('extracts label from first option without =', () => {
			const content = '```{python setup}\nx = 1\n```\n';
			const result = parseQuarto(content);
			const block = result.blocks[0] as QuartoCodeBlock;
			expect(block.label).toBe('setup');
			expect(block.options).toBe('setup');
		});

		it('label with comma-separated options', () => {
			const content = '```{python my-label, echo=FALSE}\nx = 1\n```\n';
			const result = parseQuarto(content);
			const block = result.blocks[0] as QuartoCodeBlock;
			expect(block.label).toBe('my-label');
		});

		it('no label when first option contains =', () => {
			const content = '```{python echo=FALSE}\nx = 1\n```\n';
			const result = parseQuarto(content);
			const block = result.blocks[0] as QuartoCodeBlock;
			expect(block.label).toBe(undefined);
		});

		it('empty options when none provided', () => {
			const content = '```{python}\nx = 1\n```\n';
			const result = parseQuarto(content);
			const block = result.blocks[0] as QuartoCodeBlock;
			expect(block.options).toBe('');
			expect(block.label).toBe(undefined);
		});
	});

	describe('Raw blocks', () => {
		it('parses a raw block', () => {
			const content = '```{=html}\n<b>bold</b>\n```\n';
			const result = parseQuarto(content);
			expect(result.blocks.length).toBe(1);
			const block = result.blocks[0] as QuartoRawBlock;
			expect(block.type).toBe(QuartoNodeType.RawBlock);
			expect(block.format).toBe('html');
			expect(block.location.begin.line).toBe(0);
			expect(block.location.end.line).toBe(2);
			expect(block.content).toBe('<b>bold</b>');
		});

		it('raw block format is lowercased', () => {
			const content = '```{=LaTeX}\n\\textbf{bold}\n```\n';
			const result = parseQuarto(content);
			const block = result.blocks[0] as QuartoRawBlock;
			expect(block.format).toBe('latex');
		});

	});

	describe('Mixed code and raw blocks', () => {
		it('code and raw blocks interleaved', () => {
			const content = [
				'# Title',
				'',
				'```{python}',
				'x = 1',
				'```',
				'',
				'```{=html}',
				'<b>bold</b>',
				'```',
				'',
				'```{r}',
				'y <- 2',
				'```',
			].join('\n');

			const result = parseQuarto(content);
			expect(result.blocks.length).toBe(3);
			expect(result.blocks[0].type).toBe(QuartoNodeType.CodeBlock);
			expect(result.blocks[1].type).toBe(QuartoNodeType.RawBlock);
			expect(result.blocks[2].type).toBe(QuartoNodeType.CodeBlock);
		});
	});

	describe('Plain fences', () => {
		it('plain fence is not parsed as a block', () => {
			const content = '```\nsome code\n```\n';
			const result = parseQuarto(content);
			expect(result.blocks.length).toBe(0);
		});

		it('plain fence with language is not parsed as a block', () => {
			const content = '```python\nsome code\n```\n';
			const result = parseQuarto(content);
			expect(result.blocks.length).toBe(0);
		});

		it('plain fence does not interfere with executable code blocks', () => {
			const content = [
				'```python',
				'# this is just markdown',
				'```',
				'',
				'```{python}',
				'x = 1',
				'```',
			].join('\n');

			const result = parseQuarto(content);
			expect(result.blocks.length).toBe(1);
			const block = result.blocks[0] as QuartoCodeBlock;
			expect(block.language).toBe('python');
			expect(block.location.begin.line).toBe(4);
		});
	});

	describe('Lines array', () => {
		it('returns split lines', () => {
			const content = 'line1\nline2\nline3';
			const result = parseQuarto(content);
			expect(result.lines.length).toBe(3);
			expect(result.lines[0]).toBe('line1');
			expect(result.lines[1]).toBe('line2');
			expect(result.lines[2]).toBe('line3');
		});

		it('content at line ranges matches block content', () => {
			const content = '# Title\n\n```{python}\nfoo\nbar\n```\n\nEnd.\n';
			const result = parseQuarto(content);
			const block = result.blocks[0] as QuartoCodeBlock;
			expect(block.content).toBe('foo\nbar');
		});
	});

	describe('Unclosed fences', () => {
		it('unclosed code block is ignored', () => {
			const content = '```{python}\nx = 1\ny = 2';
			const result = parseQuarto(content);
			expect(result.blocks.length).toBe(0);
		});

		it('unclosed raw block is ignored', () => {
			const content = '```{=html}\n<b>bold</b>';
			const result = parseQuarto(content);
			expect(result.blocks.length).toBe(0);
		});
	});
});
