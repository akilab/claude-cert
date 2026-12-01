// 疑似環境の最後の演習：Messages API（生の HTTP）・クライアント SDK・Claude Agent SDK を、同じ仕事で比べる。
// 根拠：docs/api-notes.md、docs/claude-code-notes.md §12（Agent SDK は Claude Code の実行ファイルを動かすライブラリ）
import { escapeHtml } from '../common.js';

const TASK = '「docs/report.md を読んで、3行で要約して」';

// 層：あなたのコード → SDK → Claude Code（別プロセス）→ Messages API → Claude
const LAYERS = [
  ['you', 'あなたのコード'],
  ['sdk', 'SDK'],
  ['cc', 'Claude Code<small>（同梱の実行ファイル）</small>'],
  ['api', 'Messages API'],
  ['model', 'Claude'],
];

const ACTOR = {
  you: 'あなたのコード', sdk: 'SDK', asdk: 'Agent SDK', cc: 'Claude Code', api: 'Messages API', model: 'Claude',
};

const WAYS = [
  {
    id: 'http',
    label: '① Messages API（生の HTTP）',
    short: '生の HTTP',
    layers: ['you', 'api', 'model'],
    summary: 'HTTP で JSON を送り、JSON を受け取る<b>窓口そのもの</b>。それ以外は、すべて自分で書きます。',
    code: `# リクエストを自分で組み立てる（curl の例。1回目）
curl https://api.anthropic.com/v1/messages \\
  -H "x-api-key: $ANTHROPIC_API_KEY" \\
  -H "anthropic-version: 2026-10-21" \\
  -H "content-type: application/json" \\
  -d '{
    "model": "claude-sonnet-5-5",
    "max_tokens": 1024,
    "tools": [{"name": "read_file",
               "description": "指定したファイルの中身を返す",
               "input_schema": {"type": "object",
                 "properties": {"path": {"type": "string"}},
                 "required": ["path"]}}],
    "messages": [{"role": "user",
                  "content": "docs/report.md を読んで、3行で要約して"}]
  }'
# → tool_use が返ったら、ファイルを読む処理を自分で実行し、
#   履歴と tool_result を足した JSON を組み立てて、もう一度送る
# → 429 や 529 なら、待って再試行する処理も自分で書く`,
    steps: [
      ['you', 'リクエストの JSON を組み立てる。ファイルを読むツール read_file も自分で定義する'],
      ['you', 'API キーをヘッダーに付けて <code>POST /v1/messages</code>', 'call'],
      ['model', 'Claude：「read_file を path=docs/report.md で使いたい」（stop_reason: tool_use）'],
      ['you', '<b>ファイルを読む処理を、自分のコードで実行する</b>'],
      ['you', '返事の content と tool_result を履歴に足して、もう一度 <code>POST /v1/messages</code>', 'call'],
      ['model', 'Claude：3行の要約（stop_reason: end_turn）'],
      ['you', 'JSON を読み、content の text を取り出して表示する'],
    ],
    caller: 'あなたのコード',
    write: ['HTTP の組み立て', 'API キーの付与', 'JSON の読み書き', 'ツールの定義と実行', 'ループ（tool_use → tool_result）', '再試行'],
  },
  {
    id: 'sdk',
    label: '② クライアント SDK',
    short: 'クライアント SDK',
    layers: ['you', 'sdk', 'api', 'model'],
    summary: 'Messages API を、<b>プログラミング言語から使いやすくした部品</b>。中でやっていることは①と同じ HTTP です。',
    code: `from anthropic import Anthropic
client = Anthropic()   # API キーは環境変数から自動で読む

tools = [{"name": "read_file", "description": "指定したファイルの中身を返す",
          "input_schema": {"type": "object",
                           "properties": {"path": {"type": "string"}},
                           "required": ["path"]}}]
messages = [{"role": "user", "content": "docs/report.md を読んで、3行で要約して"}]

while True:
    msg = client.messages.create(model="claude-sonnet-5-5", max_tokens=1024,
                                 tools=tools, messages=messages)
    if msg.stop_reason != "tool_use":
        break
    messages.append({"role": "assistant", "content": msg.content})  # 丸ごと戻す
    results = []
    for block in msg.content:
        if block.type == "tool_use":
            text = open(block.input["path"]).read()    # ← ツールの中身は自分で書く
            results.append({"type": "tool_result", "tool_use_id": block.id, "content": text})
    messages.append({"role": "user", "content": results})

print(msg.content[0].text)`,
    steps: [
      ['you', '<code>client.messages.create(...)</code> を呼ぶ。ツール read_file は自分で定義する'],
      ['sdk', 'API キーをヘッダーに付け、JSON にして送る'],
      ['sdk', '<code>POST /v1/messages</code>（429 や 529 なら、SDK が自動で再試行）', 'call'],
      ['model', 'Claude：「read_file を使いたい」（tool_use）'],
      ['sdk', '返事を、型のついたオブジェクトにしてあなたに渡す'],
      ['you', '<b>ファイルを読む処理を、自分のコードで実行する</b>。履歴に tool_result を足して、もう一度 create'],
      ['sdk', '<code>POST /v1/messages</code>', 'call'],
      ['model', 'Claude：3行の要約（end_turn）'],
      ['you', '<code>msg.content[0].text</code> を表示する'],
    ],
    caller: 'SDK（あなたのコードが create を呼ぶたびに1回）',
    write: ['ツールの定義と実行', 'ループ（Tool Runner に任せることもできる）', '履歴の管理'],
  },
  {
    id: 'agent',
    label: '③ Claude Agent SDK',
    short: 'Claude Agent SDK',
    layers: ['you', 'sdk', 'cc', 'api', 'model'],
    summary: '<b>Claude Code をライブラリにしたもの</b>。SDK の中に Claude Code の実行ファイルが同梱されていて、それを<b>別のプロセスとして動かします</b>。Messages API を呼ぶのは、あなたのコードではなく、中で動く Claude Code です。',
    code: `import asyncio
from claude_agent_sdk import query, ClaudeAgentOptions

async def main():
    async for message in query(
        prompt="docs/report.md を読んで、3行で要約して",
        options=ClaudeAgentOptions(allowed_tools=["Read"]),
    ):
        print(message)   # 途中経過と最終結果が順に流れてくる

asyncio.run(main())

# ツールの定義も、ファイルを読む処理も、ループも書いていない
# → すべて、中で動く Claude Code が行う`,
    steps: [
      ['you', '<code>query(prompt=..., options=...)</code> を呼ぶ。依頼の文章と設定を渡すだけ'],
      ['asdk', '同梱の <b>Claude Code の実行ファイルを、別のプロセスとして起動</b>する'],
      ['cc', 'CLAUDE.md や settings.json を読み込み、組み込みツール（Read・Edit・Bash など）の定義と system プロンプトを付ける'],
      ['cc', '<code>POST /v1/messages</code>', 'call'],
      ['model', 'Claude：「Read を docs/report.md で使いたい」（tool_use）'],
      ['cc', '権限を確認（Read は allowed_tools にある）→ <b>Claude Code がファイルを読む</b>。あなたのコードは何もしない'],
      ['cc', '<code>POST /v1/messages</code>（tool_result を付けて）', 'call'],
      ['model', 'Claude：3行の要約（end_turn）'],
      ['asdk', 'Claude Code が出したメッセージを、あなたのコードに順に渡す'],
      ['you', 'メッセージを受け取って表示する'],
    ],
    caller: 'Claude Code（あなたのコードは直接呼ばない。必要なだけ何回でも）',
    write: ['依頼の文章', '設定（使ってよいツールなど）', '独自のツールが要るときだけ、その定義'],
  },
];

let current = 'http';
let timer = null;

function layersHtml(way, active) {
  return `<div class="cmp-layers" aria-label="構成">
    ${LAYERS.map(([id, name], i) => {
      const on = way.layers.includes(id);
      const label = id === 'sdk' && way.id === 'agent' ? 'Agent SDK' : name;
      const cls = ['cmp-layer', `l-${id}`, on ? '' : 'off', active === id || (active === 'asdk' && id === 'sdk') ? 'active' : ''].join(' ');
      const arrow = i < LAYERS.length - 1 ? '<span class="cmp-arrow" aria-hidden="true">→</span>' : '';
      return `<div class="${cls}">${on ? label : `<s>${label}</s><small>なし</small>`}</div>${arrow}`;
    }).join('')}
  </div>`;
}

function stepHtml(way, [actor, text, kind], i) {
  return `<li class="cmp-step ${kind === 'call' ? 'call' : ''}" data-i="${i}">
    <span class="cmp-actor a-${actor}">${ACTOR[actor]}</span><span class="cmp-text">${text}</span>
  </li>`;
}

function render(root) {
  const way = WAYS.find((w) => w.id === current);
  root.innerHTML = `
    <div class="cmp-task">同じ仕事 ${escapeHtml(TASK)} を、3つの方法でやってみます。</div>
    <div class="cmp-tabs" role="tablist">
      ${WAYS.map((w) => `<button type="button" role="tab" class="cmp-tab" data-way="${w.id}" aria-selected="${w.id === current}">${w.label}</button>`).join('')}
    </div>
    <p class="cmp-summary">${way.summary}</p>
    <div id="cmp-layers">${layersHtml(way)}</div>
    <div class="cmp-grid">
      <div>
        <p class="cmp-h">あなたが書くコード</p>
        <pre class="cmp-code"><code>${escapeHtml(way.code)}</code></pre>
      </div>
      <div>
        <div class="cmp-h-row"><p class="cmp-h">実行したときの流れ</p>
          <span><button type="button" class="btn small primary" id="cmp-play">▶ 実行してみる</button>
          <button type="button" class="btn small" id="cmp-all">すべて表示</button></span></div>
        <ol class="cmp-steps" id="cmp-steps">${way.steps.map((s, i) => stepHtml(way, s, i)).join('')}</ol>
        <div class="cmp-result" id="cmp-result" hidden>
          <p><b>Messages API を呼んだのは：</b>${way.caller}</p>
          <p><b>あなたが書いたもの：</b>${way.write.join('、')}</p>
        </div>
      </div>
    </div>
    ${tableHtml()}
    <div class="callout cmp-point">
      <p><b>Agent SDK だけ、構成がそもそも違う</b>：①と②は、あなたのコード（または SDK）が Messages API を直接呼びます。③では、SDK の中に同梱された <b>Claude Code の実行ファイルが別のプロセスとして動き</b>、その Claude Code が Messages API を呼びます。だから、組み込みツール・権限・フック・CLAUDE.md の読み込みなど、Claude Code の機能がそのまま使えます。公式ドキュメントも「Claude Code をライブラリとして」「Claude Code の実行ファイルを動かすライブラリ」と説明しています。</p>
      <p><b>Tool Runner との違い</b>：②の SDK にも、ツールのループを回す補助（Tool Runner）があります。ただし回すのは<b>自分で定義したツール</b>だけで、ファイル操作やコマンド実行のような組み込みツールはありません。</p>
    </div>`;
  root.querySelectorAll('.cmp-tab').forEach((b) => b.addEventListener('click', () => { current = b.dataset.way; stop(); render(root); }));
  root.querySelector('#cmp-play').addEventListener('click', () => play(root, way));
  root.querySelector('#cmp-all').addEventListener('click', () => { stop(); showAll(root, way); });
}

function tableHtml() {
  const rows = [
    ['何か', 'Claude と話す窓口（HTTP）', '窓口を言語から使いやすくした部品', 'Claude Code をライブラリにしたもの'],
    ['中で動くもの', '—', 'HTTP のリクエスト', '同梱の Claude Code の実行ファイル（別プロセス）'],
    ['Messages API を呼ぶのは', 'あなたのコード', 'SDK', 'Claude Code'],
    ['ツール', 'すべて自分で定義・実行', 'すべて自分で定義・実行', '組み込みツール（Read・Edit・Bash など）＋独自のツール'],
    ['ループ', '自分で書く', '自分で書く（Tool Runner も可）', 'Claude Code が回す'],
    ['権限・フック・CLAUDE.md', 'なし', 'なし', 'Claude Code と同じ仕組みが使える'],
    ['向く場面', 'SDK のない言語、仕組みの理解', 'アプリに分類・要約などを組み込む', 'ファイルの読み書きやコマンドの実行をするエージェント'],
  ];
  return `<div class="table-wrap cmp-table"><table>
    <tr><th></th>${WAYS.map((w) => `<th>${w.short}</th>`).join('')}</tr>
    ${rows.map(([h, ...cells]) => `<tr><th>${h}</th>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}
  </table></div>`;
}

function stop() { clearTimeout(timer); timer = null; }

function setActive(root, way, i) {
  root.querySelectorAll('.cmp-step').forEach((li) => {
    const n = Number(li.dataset.i);
    li.classList.toggle('shown', n <= i);
    li.classList.toggle('now', n === i);
  });
  const actor = i >= 0 ? way.steps[i][0] : null;
  root.querySelector('#cmp-layers').innerHTML = layersHtml(way, actor);
}

function showAll(root, way) {
  setActive(root, way, way.steps.length - 1);
  root.querySelectorAll('.cmp-step').forEach((li) => li.classList.remove('now'));
  root.querySelector('#cmp-layers').innerHTML = layersHtml(way);
  root.querySelector('#cmp-result').hidden = false;
}

function play(root, way) {
  stop();
  root.querySelector('#cmp-result').hidden = true;
  let i = 0;
  const tick = () => {
    setActive(root, way, i);
    i += 1;
    if (i < way.steps.length) timer = setTimeout(tick, 1100);
    else timer = setTimeout(() => showAll(root, way), 1100);
  };
  tick();
}

export function renderCompare(root) {
  current = 'http';
  stop();
  render(root);
}
