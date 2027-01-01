set -e
R=$(mktemp -d)
cp -R tools handbook "$R/"
cd "$R"
# 反例：台账条目 check 写成恒真形态（true / eval true / 壳层选项形态 / 复合语句 / 壳层前缀＋复合或分组 / 反引号命令替换 / cat 输入重定向 / 空或纯注释脚本 / 嵌套执行壳与反引号包 cat 重定向 / 引号 path / 分组内 cat 重定向 / heredoc 与 here-string 重定向 / 前置赋值＋exec 或命令替换 / && 链 exec 持久 stdin） / 轮 7 起含 cat 选项变体 / here-string 词内反引号命令替换 / bash 常数式比较与复合（(( 1 == 1 )) · [[ 1 == 1 && 1 == 1 ]] · let '1 == 1'） / 轮 8 起含尾段恒真脚本（false; true · grep -q '^#' handbook/01-ruler.md; true · sh -c 'false; true'）与 test·[ 复合常数式（test 1 -eq 1 -a 2 -eq 2 · [ 1 = 1 -a 2 = 2 ] · [ ! -z x ] · test \( 1 = 1 \)） / 轮 9 起含 POSIX 反斜杠续行（`false; \`+换行+`true` · `[ 1 = 1 -a \`+换行+`2 = 2 ]`  / 轮 10 起含 heredoc 感知续行（正文含单引号 don't / 裸 ' 的 heredoc 后接反斜杠续行恒真 · quoted 定界词与 unquoted 正文续行语义）等；轮 11 起含算子内续行拆开的 heredoc（<\<换行>< 等）、`)`/反引号命令位注释、反引号内 heredoc 闭合反引号、管道/与或算符后换行、按字面定界词（变量/命令替换/反引号）与 while-break / 轮 12 起含反引号内 `#` 注释同行闭合（闭合反引号截断注释）、`$( )`/`$(( ))`/反引号词尾 `#` 非注释、until/for 体 break；轮 13 起含 `$( )` 命令替换内 `#` 紧贴非空白字符时同行闭合 `)`（`;# c )` / `(true)# c )` 族，L-82..L-93）——命令恒返 0，任务做没做都能"过"，是橡皮章不是判据
cat > ledger.json <<'JSON'
{
  "schema": "ledger/v1",
  "rp": "RP-TEST",
  "entries": [
    {
      "id": "L-01",
      "task": "恒真伪判据（橡皮章）",
      "check": { "cmd": "true", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-02",
      "task": "壳层同义恒真（eval true）",
      "check": { "cmd": "eval true", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-03",
      "task": "壳层选项残边（command -- true）",
      "check": { "cmd": "command -- true", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-04",
      "task": "复合语句恒真（for i in 1; do true; done）",
      "check": { "cmd": "for i in 1; do true; done", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-05",
      "task": "复合语句恒真（if true; then true; else false; fi）",
      "check": { "cmd": "if true; then true; else false; fi", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-06",
      "task": "壳层前缀＋分组（time { true; }）",
      "check": { "cmd": "time { true; }", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-07",
      "task": "反引号命令替换（`true`）",
      "check": { "cmd": "`true`", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-08",
      "task": "cat 输入重定向（cat </dev/null）",
      "check": { "cmd": "cat </dev/null", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-09",
      "task": "空脚本经壳层（sh -c ''）",
      "check": { "cmd": "sh -c ''", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-10",
      "task": "壳层前缀＋复合语句（time if true; then true; fi）",
      "check": { "cmd": "time if true; then true; fi", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-11",
      "task": "嵌套执行壳包 cat 重定向（sh -c 'cat </dev/null'）",
      "check": { "cmd": "sh -c 'cat </dev/null'", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-12",
      "task": "反引号包 cat 重定向（`cat </dev/null`）",
      "check": { "cmd": "`cat </dev/null`", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-13",
      "task": "引号路径输入重定向（cat < '/dev/null'）",
      "check": { "cmd": "cat < '/dev/null'", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-14",
      "task": "分组内 cat 重定向（time { cat </dev/null; }）",
      "check": { "cmd": "time { cat </dev/null; }", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-15",
      "task": "heredoc 重定向（cat <<EOF … EOF）",
      "check": { "cmd": "cat <<EOF\nhello\nEOF", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-16",
      "task": "前置赋值＋exec 持久 stdin（X=1 exec 0</dev/null; cat）",
      "check": { "cmd": "X=1 exec 0</dev/null; cat", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-17",
      "task": "前置赋值＋命令替换（x=$(cat </dev/null)）",
      "check": { "cmd": "x=$(cat </dev/null)", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-18",
      "task": "here-string 重定向（cat <<< \"\"）",
      "check": { "cmd": "cat <<< \"\"", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-19",
      "task": "&& 链 exec 持久 stdin（exec 0</dev/null && cat）",
      "check": { "cmd": "exec 0</dev/null && cat", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-20",
      "task": "cat 选项变体（cat -n </dev/null）",
      "check": { "cmd": "cat -n </dev/null", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-21",
      "task": "cat 选项＋heredoc（cat -n <<EOF … EOF）",
      "check": { "cmd": "cat -n <<EOF\nEOF", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-22",
      "task": "here-string 词内反引号（cat <<< `echo hi`）",
      "check": { "cmd": "cat <<< `echo hi`", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-23",
      "task": "bash 算术常数式比较（(( 1 == 1 ))）",
      "check": { "cmd": "(( 1 == 1 ))", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-24",
      "task": "bash 条件复合（[[ 1 == 1 && 1 == 1 ]]）",
      "check": { "cmd": "[[ 1 == 1 && 1 == 1 ]]", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-25",
      "task": "cat 选项结束符（cat -- /dev/null）",
      "check": { "cmd": "cat -- /dev/null", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-26",
      "task": "exec 持久 stdin＋cat 选项（exec 0</dev/null; cat -n）",
      "check": { "cmd": "exec 0</dev/null; cat -n", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-27",
      "task": "bash 算术常数式逻辑与（(( 1 && 1 ))）",
      "check": { "cmd": "(( 1 && 1 ))", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-28",
      "task": "bash 条件复合短选项（[[ -n x && -n y ]]）",
      "check": { "cmd": "[[ -n x && -n y ]]", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-29",
      "task": "let 常数式比较（let '1 == 1'）",
      "check": { "cmd": "let '1 == 1'", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-30",
      "task": "尾段恒真（false; true）",
      "check": { "cmd": "false; true", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-31",
      "task": "真实判据＋尾段恒真（grep -q '^#' handbook/01-ruler.md; true）",
      "check": { "cmd": "grep -q '^#' handbook/01-ruler.md; true", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-32",
      "task": "子壳 -c 串尾段恒真（sh -c 'false; true'）",
      "check": { "cmd": "sh -c 'false; true'", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-33",
      "task": "test -a 复合常数式（test 1 -eq 1 -a 2 -eq 2）",
      "check": { "cmd": "test 1 -eq 1 -a 2 -eq 2", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-34",
      "task": "[ -a 复合常数式（[ 1 = 1 -a 2 = 2 ]）",
      "check": { "cmd": "[ 1 = 1 -a 2 = 2 ]", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-35",
      "task": "[ 段首 ! 取反常数式（[ ! -z x ]）",
      "check": { "cmd": "[ ! -z x ]", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-36",
      "task": "test 转义括号分组常数式（test \\( 1 = 1 \\)）",
      "check": { "cmd": "test \\( 1 = 1 \\)", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-37",
      "task": "反斜杠续行＋尾段恒真（false; \\<换行>true）",
      "check": { "cmd": "false; \\\ntrue", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-38",
      "task": "真实判据＋续行尾段恒真（grep -q '^#' handbook/01-ruler.md; \\<换行>true）",
      "check": { "cmd": "grep -q '^#' handbook/01-ruler.md; \\\ntrue", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-39",
      "task": "[ -a 复合常数式＋续行（[ 1 = 1 -a \\<换行>2 = 2 ]）",
      "check": { "cmd": "[ 1 = 1 -a \\\n2 = 2 ]", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-40",
      "task": "test 常数式＋续行（test \\<换行>1 = 1）",
      "check": { "cmd": "test \\\n1 = 1", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-41",
      "task": "[ ] && 链＋续行（[ 1 = 1 ] && \\<换行>[ 2 = 2 ]）",
      "check": { "cmd": "[ 1 = 1 ] && \\\n[ 2 = 2 ]", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-42",
      "task": "bash 算术常数式＋串尾续行（(( 1 == 1 )) \\<换行>）",
      "check": { "cmd": "(( 1 == 1 )) \\\n", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-43",
      "task": "heredoc 正文单引号（don't）＋续行尾段恒真（cat <<EOF … EOF；false; \\<换行>true）",
      "check": { "cmd": "cat <<EOF\ndon't\nEOF\nfalse; \\\ntrue", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-44",
      "task": "quoted heredoc 正文单引号＋[ -a 复合常数式＋续行（cat <<'EOF' … EOF；[ 1 = 1 -a \\<换行>2 = 2 ]）",
      "check": { "cmd": "cat <<'EOF'\n'\nEOF\n[ 1 = 1 -a \\\n2 = 2 ]", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-45",
      "task": "heredoc 正文单引号（don't）＋裸续行恒真（cat <<EOF … EOF；\\<换行>true）",
      "check": { "cmd": "cat <<EOF\ndon't\nEOF\n\\\ntrue", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-46",
      "task": "双引号定界 heredoc＋真实判据＋续行尾段恒真（cat <<\"EOF\" … EOF；grep -q x f; \\<换行>true）",
      "check": { "cmd": "cat <<\"EOF\"\ndon't\nEOF\ngrep -q x f; \\\ntrue", "expect_rc": 0 },
      "boundary": ["tools/"],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-47",
      "task": "heredoc 算符内续行（<\\<换行><EOF）＋正文单引号＋续行尾段恒真",
      "check": {
        "cmd": "cat <\\\n<EOF\ndon't\nEOF\nfalse; \\\ntrue",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-48",
      "task": "heredoc 算符内续行＋单引号定界（<\\<换行><'EOF'）＋正文单引号＋续行尾段恒真",
      "check": {
        "cmd": "cat <\\\n<'EOF'\ndon't\nEOF\nfalse; \\\ntrue",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-49",
      "task": "heredoc 算符/定界词内续行（<\\<换行><EO\\<换行>F）＋真实判据＋续行尾段恒真",
      "check": {
        "cmd": "cat <\\\n<EO\\\nF\ndon't\nEOF\ngrep -q x f; \\\ntrue",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-50",
      "task": "`)` 后注释含单引号＋续行尾段恒真（( true )# don't；false; \\<换行>true）",
      "check": {
        "cmd": "( true )# don't\nfalse; \\\ntrue",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-51",
      "task": "反引号命令位注释含单引号＋续行尾段恒真（x=`# don't；echo hi`；false; \\<换行>true）",
      "check": {
        "cmd": "x=`# don't\necho hi`\nfalse; \\\ntrue",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-52",
      "task": "反引号命令位注释＋cat 重定向＋续行尾段恒真（x=`# don't；cat </dev/null`；false; \\<换行>true）",
      "check": {
        "cmd": "x=`# don't\ncat </dev/null`\nfalse; \\\ntrue",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-53",
      "task": "反引号内单引号定界 heredoc 行尾闭合反引号＋续行尾段恒真",
      "check": {
        "cmd": "x=`cat <<'EOF'\nhi\nEOF`\nfalse; \\\ntrue",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-54",
      "task": "反引号内双引号定界 heredoc 行尾闭合反引号＋续行尾段恒真",
      "check": {
        "cmd": "x=`cat <<\"EOF\"\nhi\nEOF`\nfalse; \\\ntrue",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-55",
      "task": "反引号内反斜杠定界 heredoc 行尾闭合反引号＋真实判据＋续行尾段恒真",
      "check": {
        "cmd": "x=`cat <<\\EOF\nhi\nEOF`\ngrep -q x f; \\\ntrue",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-56",
      "task": "反引号内 <<- 单引号定界 heredoc 行尾闭合反引号＋续行尾段恒真",
      "check": {
        "cmd": "x=`cat <<-'EOF'\nhi\nEOF`\nfalse; \\\ntrue",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-57",
      "task": "反引号内 heredoc 正文含裸单引号＋行尾闭合反引号＋续行尾段恒真",
      "check": {
        "cmd": "x=`cat <<'EOF'\n'\nEOF`\nfalse; \\\ntrue",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-58",
      "task": "管道算符后换行（false |\\<换行>true）",
      "check": {
        "cmd": "false |\ntrue",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-59",
      "task": "管道算符后换行夹注释行（false |；# comment；true）",
      "check": {
        "cmd": "false |\n# comment\ntrue",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-60",
      "task": "多行管道算子续行（false |；false |；true）",
      "check": {
        "cmd": "false |\nfalse |\ntrue",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-61",
      "task": "heredoc 管道＋算子后换行＋正文单引号＋续行尾段恒真（cat <<EOF |；cat；don't；EOF；false; \\<换行>true）",
      "check": {
        "cmd": "cat <<EOF |\ncat\ndon't\nEOF\nfalse; \\\ntrue",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-62",
      "task": "未引号命令替换定界词按字面（cat <<$(echo EOF)；正文 don't；exit 1 被吞）",
      "check": {
        "cmd": "cat <<$(echo EOF)\ndon't\nEOF\nexit 1",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-63",
      "task": "未引号反引号定界词按字面（cat <<`echo EOF`；正文 don't；exit 1 被吞）",
      "check": {
        "cmd": "cat <<`echo EOF`\ndon't\nEOF\nexit 1",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-64",
      "task": "带引号命令替换定界词按字面（cat <<'$(echo EOF)'；正文 don't；行匹配定界词后续行尾段恒真）",
      "check": {
        "cmd": "cat <<'$(echo EOF)'\ndon't\n$(echo EOF)\nfalse; \\\ntrue",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-65",
      "task": "while 条件 heredoc 正文单引号＋条件恒真＋体 break（while cat <<EOF … EOF do break; done）",
      "check": {
        "cmd": "while cat <<EOF\ndon't\nEOF\ndo break; done",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-66",
      "task": "while 条件恒真＋体 break（while true; do break; done）",
      "check": {
        "cmd": "while true; do break; done",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-67",
      "task": "反引号内 # 注释同行闭合（x=`true # c`）【轮12 V11-01】",
      "check": {
        "cmd": "x=`true # c`",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-68",
      "task": "反引号内 # 注释同行闭合＋续行尾段恒真（x=`true # c`；false; \\<换行>true）",
      "check": {
        "cmd": "x=`true # c`\nfalse; \\\ntrue",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-69",
      "task": "反引号纯注释空替换＋续行尾段恒真（`# c`；false; \\<换行>true）",
      "check": {
        "cmd": "`# c`\nfalse; \\\ntrue",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-70",
      "task": "反引号内注释即全部内容（x=`# todo`）",
      "check": {
        "cmd": "x=`# todo`",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-71",
      "task": "或分支空命令替换（false || `# c`）",
      "check": {
        "cmd": "false || `# c`",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-72",
      "task": "反引号内 cat 重定向＋注释同行闭合（x=`cat </dev/null # c`）",
      "check": {
        "cmd": "x=`cat </dev/null # c`",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-73",
      "task": "反引号纯注释空替换赋值＋尾段恒真（x=`# c`; true）",
      "check": {
        "cmd": "x=`# c`; true",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-74",
      "task": "独立反引号内 # 注释同行闭合（`true # c`）",
      "check": {
        "cmd": "`true # c`",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-75",
      "task": "反引号内 cat 重定向＋注释同行闭合＋续行尾段恒真",
      "check": {
        "cmd": "x=`cat </dev/null # c`\nfalse; \\\ntrue",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-76",
      "task": "独立反引号纯注释空替换＋尾段恒真（`# c`; true）",
      "check": {
        "cmd": "`# c`; true",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-77",
      "task": "until 条件恒假＋体 break（until false; do break; done）【轮12 V11-05】",
      "check": {
        "cmd": "until false; do break; done",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-78",
      "task": "for 单元素列表＋体 break（for i in 1; do break; done）【轮12 V11-05】",
      "check": {
        "cmd": "for i in 1; do break; done",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-79",
      "task": "for 多元素列表＋体 break（for i in 1 2; do break; done）【轮12 V11-05】",
      "check": {
        "cmd": "for i in 1 2; do break; done",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-80",
      "task": "$( ) 词尾 # 非注释＋echo 恒真（echo $(echo hi)# c）【轮12 V11-02】",
      "check": {
        "cmd": "echo $(echo hi)# c",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-81",
      "task": "$( ) 词尾 # 非注释＋尾段 exit 0（x=$(true)# ; exit 0）【轮12 V11-02】",
      "check": {
        "cmd": "x=$(true)# ; exit 0",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-82",
      "task": "$( ) 内 # 注释同行闭合 )＋true（x=$(true;# c )）【轮13 V12-01】",
      "check": {
        "cmd": "x=$(true;# c )",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-83",
      "task": "$( ) 内 # 注释同行闭合 )＋echo 恒真（x=$(echo hi;# c )）【轮13 V12-01】",
      "check": {
        "cmd": "x=$(echo hi;# c )",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-84",
      "task": "$( ) 内子壳 # 注释同行闭合 )（x=$( (true)# c )）【轮13 V12-01】",
      "check": {
        "cmd": "x=$( (true)# c )",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-85",
      "task": "$( ) 内子壳后 ;# 注释同行闭合 )（x=$( (true);# c )）【轮13 V12-01】",
      "check": {
        "cmd": "x=$( (true);# c )",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-86",
      "task": "$( ) 内子壳恒假＋# 注释＋|| true（x=$( (false)# c ) || true）【轮13 V12-01】",
      "check": {
        "cmd": "x=$( (false)# c ) || true",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-87",
      "task": "$( ) 内 # 注释同行闭合 )＋续行尾段恒真（x=$(true;# c ) 后接 false; 续行 true）【轮13 V12-01】",
      "check": {
        "cmd": "x=$(true;# c )\nfalse; \\\ntrue",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-88",
      "task": "if 条件 $( ) 内子壳 # 注释同行闭合 )（if $( (true)# c ); then :; fi）【轮13 V12-01】",
      "check": {
        "cmd": "if $( (true)# c ); then :; fi",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-89",
      "task": "$( ) 内子壳 # 空注释同行闭合 )（x=$( (true)# )）【轮13 V12-01】",
      "check": {
        "cmd": "x=$( (true)# )",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-90",
      "task": "$( ) 内子壳 #c 紧贴注释同行闭合 )（x=$( (true)#c )）【轮13 V12-01】",
      "check": {
        "cmd": "x=$( (true)#c )",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-91",
      "task": "$( ) 内子壳 # 注释＋原值引用恒真（y=$( (true)# c ); x=$y）【轮13 V12-01】",
      "check": {
        "cmd": "y=$( (true)# c ); x=$y",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-92",
      "task": "嵌套 $( ) 内子壳 # 注释同行闭合 )（x=$(echo $( (true)# c ) )）【轮13 V12-01】",
      "check": {
        "cmd": "x=$(echo $( (true)# c ) )",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    },
    {
      "id": "L-93",
      "task": "$( ) 内 # 注释同行闭合 )＋管道 cat（x=$(true;# c ) | cat）【轮13 V12-01】",
      "check": {
        "cmd": "x=$(true;# c ) | cat",
        "expect_rc": 0
      },
      "boundary": [
        "tools/"
      ],
      "deps": [],
      "kind": "done",
      "tri_state": "可复算",
      "status": "未开工"
    }
  ]
}
JSON
node tools/ratchet.mjs ledger lint ledger.json --json 2>&1