"""R2: use displayed ASCII coordinates with terminal auto-wrap enabled in the test renderer."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from requirements import OLD, FIX, HERE, suite, configure, replace, check

CASE = r'''
  test("select ASCII text at its displayed coordinates below the rule", async () => {
    const copied: string[] = []
    open = harness({width:40, height:12, writeClipboard:text=>copied.push(text)})
    for (let i=0; i<12; i++) open.tui.writeLine("previous")
    open.tui.writeLine("(나) | name | status |\n| --- | --- |\n| ABCD | yes |\nbelow")
    await sleep(40)
    const lines = open.frame().split("\n")
    const row = lines.findIndex(line=>line.includes("ABCD"))
    expect(row).toBeGreaterThan(0)
    const x = Bun.stringWidth(lines[row].split("ABCD")[0])+1
    const send = (code:number, col:number, end:string) => open!.send(`\x1b[<${code};${col};${row+1}${end}`)
    send(0,x,"M")
    send(32,x+2,"M")
    await sleep(40)
    send(0,x+2,"m")
    await sleep(40)
    expect(copied).toEqual(["ABC"])
  })
'''


def coordinate_case():
    src=suite(OLD)
    point=src.index('  test("마크다운 표는 셀 구분선')
    src=src[:point]+CASE+src[point:]
    marker="    const w = charWidth(ch)"
    assert src.count(marker)==1
    return src.replace(marker,marker+"\n    if (w > 0 && col + w > width) { row = Math.min(height-1,row+1); col=0 }")


if __name__=="__main__":
    with TemporaryDirectory(dir=HERE.parent) as tmp:
        root=Path(tmp)
        configure(root)
        replace(root/"workload_grade.py","    for key, code in CASES.items():",
                "    for key, code in {'coordinate':"+repr(coordinate_case())+"}.items():")
        for rev in (OLD,FIX):
            grade=check(root,rev,rev)
            print(rev,grade["symptoms"])
            assert grade["symptoms"]["coordinate"]==(rev==FIX)
