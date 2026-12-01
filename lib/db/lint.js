// Finds adb facade calls whose promise is dropped (a missing `await` returns a Promise where a row
// was expected: silent wrong data). Used by test/dbLint.test.js on lib/ and routes/.
// A call is fine when what precedes it on its line ends in await / await ( / return / => , or the line
// carries `// adb-ok` (e.g. it is collected into Promise.all([...])). An arrow inside .forEach( /
// .map( on the same line doesn't count: those drop or collect promises.
const CALL = /\b(?:adb\.(?:one|many|run|exec|tx)|t\.(?:one|many|run|exec))\(/g;   // t = the tx object

function findUnawaited(source) {
  const bad = [];
  source.split("\n").forEach((line, i) => {
    if (/\/\/\s*adb-ok/.test(line)) return;
    CALL.lastIndex = 0;
    let m;
    while ((m = CALL.exec(line))) {
      const before = line.slice(0, m.index).trimEnd();
      const loop = /\.(forEach|map|filter|some|every)\(/.test(before);
      if ((/(\bawait\s*\(?|\breturn|=>)$/.test(before) && !(loop && /=>$/.test(before))) || /Promise\.(all|allSettled|race)\(\s*\[?$/.test(before)) continue;
      bad.push({ line: i + 1, text: line.trim() });
    }
  });
  return bad;
}

module.exports = { findUnawaited };
