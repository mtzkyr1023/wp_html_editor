<?php
/*
 * 目次ショートコード (新版): [show_heading_toc_v2]
 *
 * Lightning Child の functions.php の「いちばん最後」に、この下の部分 (if から最後の } まで) を貼り付けて使う。
 * ※ 1行目の「<?php」は functions.php の先頭にすでにあるので、貼り付けない。
 *
 * 旧版 [show_heading_toc] との違い:
 *   - 旧版は「ページの最後の見出し2つ (前の記事・次の記事) を除く」作りのため、
 *     次の記事がない最新記事や下書きでは、本文の最後の見出しが目次から消えていた。
 *   - 新版は、前後の記事・コメント欄にある見出しと、空の見出しを「場所」で除く。
 *   - 移動先の位置をクリック・スクロールのたびに測り直す (画像の読み込みで位置がずれても正しく飛ぶ)。
 *   - 見た目 (ID・クラス名) は旧版と同じなので、今のデザイン (CSS) がそのまま効く。
 * 旧版はそのまま残すので、旧版を使っている記事には影響しない。
 */
if ( ! function_exists( 'eza_show_heading_toc_v2' ) ) {
	function eza_show_heading_toc_v2() {
		$html = '<div id="heading-toc"><p class="toc-title">目次</p>'
			. '<div id="toc-content"><p>目次を生成中...</p></div>'
			. '<div id="toc-line"></div></div>';

		// JavaScript は <<<'JS' 〜 JS; の間にそのまま書く (PHP の引用符を気にしなくてよい書き方)
		$js = <<<'JS'
<script>
document.addEventListener("DOMContentLoaded", function () {
  // 目次に入れない場所: 前の記事・次の記事、コメント欄、目次そのもの
  var EXCLUDE = ".postNextPrev, #comments, .comments-area, #respond, #heading-toc";
  var box = document.getElementById("toc-content");
  if (!box) return;

  var headings = Array.prototype.filter.call(
    document.querySelectorAll("h2, h3, h4, h5, h6"),
    function (h) { return !h.closest(EXCLUDE) && h.textContent.trim() !== ""; }
  );
  if (!headings.length) { box.innerHTML = ""; return; }

  // 見出しの位置 (ページの上からの距離)。その時点の位置を毎回測る
  function yOf(h) { return Math.round(window.scrollY + h.getBoundingClientRect().top - 30); }

  // 見出しへ移動する。移動中に画像が読み込まれて位置がずれたら、止まったあとに合わせ直す
  function jumpTo(h) {
    window.scrollTo({ top: yOf(h) + 1, behavior: "smooth" });
    var last = -1, tries = 0;
    var timer = setInterval(function () {
      var y = window.scrollY;
      if (y !== last) { last = y; return; }   // まだ動いている
      clearInterval(timer);
      if (Math.abs(y - (yOf(h) + 1)) > 2 && tries++ < 3) window.scrollTo({ top: yOf(h) + 1 });
    }, 150);
    setTimeout(function () { clearInterval(timer); }, 5000);
  }

  var list = document.createElement("ul");
  list.className = "toc-list";
  var items = headings.map(function (h) {
    var li = document.createElement("li");
    li.className = "toc-item toc-h" + h.tagName.substring(1);
    var a = document.createElement("a");
    a.href = "#";
    a.textContent = h.textContent.trim();
    a.addEventListener("click", function (e) {
      e.preventDefault();
      jumpTo(h);
    });
    li.appendChild(a);
    list.appendChild(li);
    return { heading: h, element: li };
  });
  box.innerHTML = ""; // 「目次を生成中...」を消す
  box.appendChild(list);

  // 縦線 (最初の丸から最後の丸まで)
  function drawLine() {
    var line = document.getElementById("toc-line");
    if (!line) return;
    var top = box.getBoundingClientRect().top;
    var first = items[0].element.getBoundingClientRect().top - top;
    var last = items[items.length - 1].element.getBoundingClientRect().top - top;
    line.style.position = "absolute";
    line.style.left = "27px";
    line.style.top = "80px";
    line.style.width = "2px";
    line.style.height = (last - first) + "px";
    line.style.background = "#d0d0ff";
  }

  // 今読んでいる見出しに active を付ける
  function updateActive() {
    var pos = window.scrollY, active = null;
    items.forEach(function (it) { if (pos + 5 >= yOf(it.heading)) active = it; }); // 数px の誤差は許す
    items.forEach(function (it) { it.element.classList.toggle("active", it === active); });
  }

  window.addEventListener("scroll", updateActive, { passive: true });
  window.addEventListener("load", function () { drawLine(); updateActive(); });
  drawLine();
  updateActive();
});
</script>
JS;

		return $html . $js;
	}
	add_shortcode( 'show_heading_toc_v2', 'eza_show_heading_toc_v2' );
}
