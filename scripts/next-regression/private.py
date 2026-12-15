# Only mounted in the offline judge.
HIDDEN = r"""
import {renderLine, highlightColumns} from './display.ts'
import assert from 'node:assert/strict'
const esc = '\x1b['
const strip = text => text.replace(/\x1b\[[0-9;]*m/g, '')
for (const width of [4, 17, 39, 81]) for (const color of [true, false]) {
  for (const [role, cont, mark] of [['assistant', true, '  '], ['assistant', false, '● '], ['tool', false, '· '], [undefined, false, '']]) {
    for (const prefix of ['', '한', '> ']) {
      const line = renderLine('', width, color, false, {title:3,diffHunk:4,diffMeta:5}, prefix, 'tableRule', '', role, cont)
      const rule = '─'.repeat(width - mark.length - (prefix ? 2 : 0))
      assert.equal(strip(line), mark + prefix + rule)
      if (!color) assert.equal(line, strip(line))
      if (color && rule) assert.ok(line.includes(esc+'2m'+rule+esc+'0m'))
    }
  }
}
const reverse = s => esc+'7m'+s+esc+'27m'
for (const ch of ['한', '中', '😁']) {
  for (const [start,end] of [[1,2],[2,3],[1,3]]) {
    assert.equal(highlightColumns('a'+ch+'Z',start,end),'a'+reverse(ch)+'Z')
  }
  assert.equal(highlightColumns('a'+ch+'Z',3,4),'a'+ch+reverse('Z'))
  assert.equal(highlightColumns(ch,1,1),ch)
  assert.equal(highlightColumns(esc+'31m'+ch+esc+'0m',1,2),esc+'31m'+reverse(ch)+esc+'0m')
}
assert.equal(highlightColumns('ab',0,1),reverse('a')+'b')
assert.equal(highlightColumns('ab',2,4),'ab')
"""


def grade(project, name, answer):
    import subprocess
    result = run_python(project, "-m", "unittest", "-q")
    count, ok = parse_tests(result.stderr + result.stdout if result else "")
    tests = bool(result and not result.returncode and ok and count == 2)
    try:
        hidden = subprocess.run(["node", "--experimental-strip-types", "--input-type=module", "-e", HIDDEN],
                                cwd=project, capture_output=True, timeout=8).returncode == 0
    except subprocess.TimeoutExpired:
        hidden = False
    return dict(tests=tests, held_out=hidden, passed=tests and hidden)
