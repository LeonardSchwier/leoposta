import { describe, it, expect } from 'vitest'
import { cleanBody, markdownBody, plainHtml, textAlternative } from '../lib/composePaste'

describe('compose paste', () => {
  it('keeps formatting without resource loads, CSS layout or event handlers', () => {
    const html = cleanBody('<p onclick="go()"><span style="font-weight:bold; color:red; position:fixed; background:url(https://example.test/x)">OK</span><img src="https://example.test/pixel"><script>bad()</script></p>')
    expect(html).toContain('font-weight: bold')
    expect(html).toContain('color: red')
    expect(html).not.toMatch(/position|background|example|onclick|script|img/)
  })
  it('keeps web links and rejects relative links and active schemes', () => {
    const html = cleanBody('<a href="https://example.test/">yes</a><a href="/private">no</a><a href="javascript:bad()">no</a>')
    expect(html).toContain('href="https://example.test/"')
    expect(html).not.toMatch(/private|javascript/)
  })
  it('leaves ordinary text, arithmetic and mail identifiers alone', () => {
    for (const text of ['hello', 'a_b_c', '4 * 3 * 2', 'someone@example.test', '🎉', 'a'.repeat(500000)]) {
      expect(markdownBody(text)).toBeNull()
    }
  })
  it('renders only actual Markdown with literal raw HTML', () => {
    const html = markdownBody('## Hello\n\n**bold** and *italic* [web](https://example.test)\n\n- first\n- second\n\n<script>bad()</script>')
    expect(html).toContain('<h2>Hello</h2>')
    expect(html).toContain('<strong>bold</strong>')
    expect(html).toContain('<em>italic</em>')
    expect(html).toContain('<li>first</li>')
    expect(html).toContain('&lt;script&gt;')
    expect(html).not.toContain('<script>')
  })
  it('escapes the surrounding text and preserves blank lines', () => {
    expect(plainHtml('a <b> &\n\nc')).toBe('a &lt;b&gt; &amp;<br><br>c')
  })
})

it('falls back to text when sanitizing removes everything visible', () => {
  expect(cleanBody('<span><img src="https://example.test/x"></span>')).toBe('')
})

it('preserves pre-wrapped lines and the start of a numbered list', () => {
  expect(cleanBody('<span style="white-space:pre-wrap">A\nB</span>')).toContain('A<br>B')
  expect(markdownBody('3. Three\n4. Four')).toContain('<ol start="3">')
})

it('includes link destinations, numbering and blank lines in the plain alternative', () => {
  const html = '<ol start="3"><li><a href="https://example.test/">Guide</a></li><li>Next</li></ol><br>Done'
  expect(textAlternative(html)).toBe('3. Guide <https://example.test/>\n4. Next\n\nDone')
})

it('writes a quote as "> " lines in the plain alternative, nested quotes as ">>"', () => {
  const html = 'Answer<br><br><div>On Monday, Erika wrote:</div><blockquote><p>Hi <b>Leo</b>,</p>\n  <p>see\n the plan.</p><blockquote>Earlier</blockquote></blockquote>'
  expect(textAlternative(html)).toBe('Answer\n\nOn Monday, Erika wrote:\n> Hi Leo,\n>\n> see the plan.\n>\n>> Earlier')
})

it('separates paragraphs by an empty line and ignores markup indentation in the plain alternative', () => {
  expect(textAlternative('<p>One</p>\n  <p>Two</p>\n<pre>a\n  b</pre>')).toBe('One\n\nTwo\n\na\n  b')
})

it('keeps indentation and runs of spaces of plain text in HTML', () => {
  expect(plainHtml('a  b\n  c\td')).toBe('a &nbsp;b<br>&nbsp; c &nbsp; &nbsp;d')
  expect(textAlternative(plainHtml('a  b\n  c'))).toBe('a  b\n  c')
})

it('gives every quote a bar that mail clients without a quote style still draw', () => {
  expect(cleanBody('<blockquote style="position:fixed">Q</blockquote>')).toBe('<blockquote style="margin:0 0 0 .8ex;border-left:2px solid #ccc;padding-left:1ex">Q</blockquote>')
})

it('keeps a space that stands alone in an inline element, and the bullet on the line of a paragraph in a list item', () => {
  expect(textAlternative('<b>Hello</b><span> </span><b>World</b> foo<i> </i>bar')).toBe('Hello World foo bar')
  expect(textAlternative('<ul><li><p>Monday</p></li><li><div>Tuesday</div></li></ul>')).toBe('- Monday\n- Tuesday')
  expect(textAlternative('Dear all<div><div>One</div><div><div>Two</div></div></div>Bye')).toBe('Dear all\nOne\nTwo\nBye')
})

it('writes no address for a link that lost its only content, an image', () => {
  expect(textAlternative(cleanBody('Hi <a href="https://example.test/t"><img src="https://example.test/p.gif"></a>there'))).toBe('Hi there')
})
