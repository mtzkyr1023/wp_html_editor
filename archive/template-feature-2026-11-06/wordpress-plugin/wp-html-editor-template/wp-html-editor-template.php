<?php
/**
 * Plugin Name: WP記事エディター テンプレート連携
 * Description: 社内ツール「WP記事エディター」から、テンプレート記事 (NewTechTemplate など) を「投稿者」権限でも使えるようにします。SEO プラグインの設定などのカスタムフィールドも新しい記事に引き継ぎます。
 * Version: 1.2.0
 * Requires at least: 6.0
 * Requires PHP: 7.4
 *
 * しくみ:
 *   GET  /wp-json/wp-html-editor/v1/template … 使うテンプレートの本文・設定の概要を返す (投稿を作れる人なら読める)
 *   POST /wp-json/wp-html-editor/v1/apply    … 指定した投稿に、テンプレートの分類・抜粋・カスタムフィールド・アイキャッチを写す
 *   POST /wp-json/wp-html-editor/v1/sync     … Elementor で作られた投稿の、本文の部分を投稿の本文に合わせる
 *
 * Elementor のテンプレートの場合:
 *   レイアウト (Elementor のデータ) はテンプレートのものを使い、その中の本文 (テキストエディターのウィジェット) だけを
 *   記事の本文に差し替える。タイトル帯 (最初の text="…") は記事タイトルにする。
 *
 * 安全のため、読めるのは「設定 > 投稿設定」で管理者が決めたテンプレート名の投稿だけです。
 * ほかの下書きや非公開の投稿は、このプラグインからは読めません。
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

const WPHE_VERSION = '1.2.0';
const WPHE_OPTION  = 'wphe_template_prefix';

/** テンプレート名 (タイトルの先頭) */
function wphe_prefix() {
	$p = trim( (string) get_option( WPHE_OPTION, 'NewTechTemplate' ) );
	return '' !== $p ? $p : 'NewTechTemplate';
}

// ---------- 設定 > 投稿設定 にテンプレート名の欄を追加 ----------
add_action(
	'admin_init',
	function () {
		register_setting(
			'writing',
			WPHE_OPTION,
			array(
				'type'              => 'string',
				'sanitize_callback' => 'sanitize_text_field',
				'default'           => 'NewTechTemplate',
			)
		);
		add_settings_field(
			WPHE_OPTION,
			'WP記事エディターのテンプレート名',
			function () {
				printf(
					'<input name="%1$s" id="%1$s" type="text" value="%2$s" class="regular-text">' .
					'<p class="description">タイトルがこの名前で始まる投稿のうち、タイトルの版番号がいちばん大きいもの (例: NewTechTemplate_v3) をテンプレートとして使います。<br>' .
					'テンプレートは下書きや非公開のままで構いません。</p>',
					esc_attr( WPHE_OPTION ),
					esc_attr( wphe_prefix() )
				);
			},
			'writing'
		);
	}
);

// ---------- テンプレートを探す ----------
/** タイトルの接頭語のあとの数字を版番号として読む (_v3 → [3], -1.2 → [1,2], 番号なし → [0]) */
function wphe_version( $title, $prefix ) {
	preg_match_all( '/\d+/', mb_substr( $title, mb_strlen( $prefix ) ), $m );
	return $m[0] ? array_map( 'intval', $m[0] ) : array( 0 );
}

function wphe_compare( $a, $b ) {
	$n = max( count( $a ), count( $b ) );
	for ( $i = 0; $i < $n; $i++ ) {
		$d = ( $a[ $i ] ?? 0 ) - ( $b[ $i ] ?? 0 );
		if ( 0 !== $d ) {
			return $d;
		}
	}
	return 0;
}

/** @return array{0: WP_Post|null, 1: int} [テンプレート, 候補の数] */
function wphe_find_template() {
	$prefix = wphe_prefix();
	$q      = new WP_Query(
		array(
			'post_type'        => 'post',
			'post_status'      => array( 'publish', 'future', 'draft', 'pending', 'private' ),
			's'                => $prefix,
			'posts_per_page'   => 100,
			'no_found_rows'    => true,
			'suppress_filters' => true,
		)
	);
	$cands  = array_values(
		array_filter(
			$q->posts,
			function ( $p ) use ( $prefix ) {
				return 0 === mb_stripos( $p->post_title, $prefix );
			}
		)
	);
	usort(
		$cands,
		function ( $a, $b ) use ( $prefix ) {
			$c = wphe_compare( wphe_version( $b->post_title, $prefix ), wphe_version( $a->post_title, $prefix ) );
			return 0 !== $c ? $c : strcmp( $b->post_modified_gmt, $a->post_modified_gmt );
		}
	);
	return array( $cands[0] ?? null, count( $cands ) );
}

// 写さないカスタムフィールド (編集中の印・古いURLの記録・キャッシュなど)
const WPHE_SKIP_META = array(
	'_edit_lock',
	'_edit_last',
	'_wp_old_slug',
	'_wp_old_date',
	'_encloseme',
	'_pingme',
	'_thumbnail_id',
	'_wp_desired_post_slug',
	'_wp_trash_meta_status',
	'_wp_trash_meta_time',
	'_wp_trash_meta_comments_status',
	'_dp_original',
);

// 投稿ごとに作り直されるキャッシュ (写すと、テンプレートの見た目のまま固まってしまう)
const WPHE_SKIP_META_PREFIX = array( '_oembed_', '_elementor_css', '_elementor_element_cache', '_elementor_page_assets', '_elementor_screenshot' );

function wphe_meta_to_copy( $post_id ) {
	$out = array();
	foreach ( get_post_meta( $post_id ) as $key => $values ) {
		if ( in_array( $key, WPHE_SKIP_META, true ) ) {
			continue;
		}
		foreach ( WPHE_SKIP_META_PREFIX as $p ) {
			if ( 0 === strpos( $key, $p ) ) {
				continue 2;
			}
		}
		$out[ $key ] = $values;
	}
	return $out;
}

function wphe_taxonomies() {
	return get_object_taxonomies( 'post', 'objects' );
}

// ---------- Elementor ----------
// ツールが本文の範囲に付ける目印 (index.html と同じ)
const WPHE_BODY_START = '<!-- wphe:body -->';
const WPHE_BODY_END   = '<!-- /wphe:body -->';
const WPHE_SC_RE      = '\[[A-Za-z_][\w-]*(?:\s[^\]]*)?\]';

/** 先頭 (続くショートコード) / 本文 / 末尾 (本文のあと最初のショートコードから) に分ける */
function wphe_split( $raw ) {
	$raw  = str_replace( "\r\n", "\n", (string) $raw );
	$head = '';
	if ( preg_match( '/^(?:\s*' . WPHE_SC_RE . ')+/u', $raw, $m ) ) {
		$head = $m[0];
	}
	$rest = substr( $raw, strlen( $head ) );
	if ( preg_match( '/' . WPHE_SC_RE . '/u', $rest, $m, PREG_OFFSET_CAPTURE ) ) {
		return array( trim( $head ), trim( substr( $rest, 0, $m[0][1] ) ), trim( substr( $rest, $m[0][1] ) ) );
	}
	return array( trim( $head ), trim( $rest ), '' );
}

/** 最初の text="…" を記事タイトルにする (ショートコードを壊す記号は全角に) */
function wphe_with_title( $s, $title ) {
	$safe = str_replace( array( '"', '[', ']', '<', '>' ), array( '”', '［', '］', '＜', '＞' ), wp_strip_all_tags( (string) $title ) );
	return preg_replace_callback(
		'/(\btext=")([^"]*)(")/u',
		function ( $m ) use ( $safe ) {
			return $m[1] . $safe . $m[3];
		},
		$s,
		1
	);
}

/**
 * ツールから直接受け取った本文を安全にする。
 * 管理者・編集者 (unfiltered_html あり) はそのまま。それ以外 (投稿者など) は、スクリプトなどを取り除きつつ
 * 記事のデザイン用の <style> は残す (WordPress 標準の処理では <style> ごと消えてしまうため)。
 */
function wphe_clean_body( $html ) {
	$html = (string) $html;
	if ( current_user_can( 'unfiltered_html' ) ) {
		return $html;
	}
	$styles = array();
	$html   = preg_replace_callback(
		'#<style\b[^>]*>(.*?)</style>#is',
		function ( $m ) use ( &$styles ) {
			$css      = str_ireplace( array( '</style', '<!--', '-->' ), '', $m[1] );
			$css      = preg_replace( '/expression\s*\(|javascript\s*:|vbscript\s*:|behavior\s*:|-moz-binding/i', '', $css );
			$css      = str_replace( '<', '', $css );
			$styles[] = wphe_scope_css( $css ); // 記事の中 (.my-custom-style) だけに効くように限定する
			return '<!--wphe-style-' . ( count( $styles ) - 1 ) . '-->';
		},
		$html
	);
	// スクリプトなどは中身ごと取り除く (wp_kses はタグだけを消して中身の文字を残すため)
	$html   = preg_replace( '#<(script|iframe|object|embed|noscript)\b[^>]*>.*?</\1\s*>#is', '', $html );
	$html   = wp_kses( $html, wp_kses_allowed_html( 'post' ) );
	foreach ( $styles as $i => $css ) {
		$html = str_replace( '<!--wphe-style-' . $i . '-->', "<style>\n" . $css . '</style>', $html );
	}
	return $html;
}

// ---------- CSS を記事の中だけに効くようにする (ツールの scopeCss と同じ考え方) ----------
const WPHE_SCOPE = '.my-custom-style';

function wphe_match_brace( $css, $open ) {
	$depth = 0;
	$len   = strlen( $css );
	for ( $i = $open; $i < $len; $i++ ) {
		$c = $css[ $i ];
		if ( '"' === $c || "'" === $c ) {
			$j = strpos( $css, $c, $i + 1 );
			$i = false === $j ? $len : $j;
			continue;
		}
		if ( '{' === $c ) {
			$depth++;
		} elseif ( '}' === $c && 0 === --$depth ) {
			return $i;
		}
	}
	return $len - 1;
}

function wphe_split_selectors( $s ) {
	$out   = array();
	$depth = 0;
	$cur   = '';
	$len   = strlen( $s );
	for ( $i = 0; $i < $len; $i++ ) {
		$c = $s[ $i ];
		if ( '(' === $c || '[' === $c ) {
			$depth++;
		}
		if ( ')' === $c || ']' === $c ) {
			$depth--;
		}
		if ( ',' === $c && 0 === $depth ) {
			$out[] = $cur;
			$cur   = '';
		} else {
			$cur .= $c;
		}
	}
	$out[] = $cur;
	return $out;
}

function wphe_scope_selector( $sel ) {
	$sel = trim( $sel );
	if ( '' === $sel || 0 === strpos( $sel, WPHE_SCOPE ) ) {
		return $sel;
	}
	// html / body / :root は記事の入れ物そのものに置き換える
	if ( preg_match( '/^(html|body|:root)(?=$|[\s>+~.:#\[])\s*(body(?=$|[\s>+~.:#\[]))?\s*/i', $sel, $m ) ) {
		return trim( WPHE_SCOPE . ' ' . substr( $sel, strlen( $m[0] ) ) );
	}
	return WPHE_SCOPE . ' ' . $sel;
}

function wphe_scope_css( $css ) {
	$css = preg_replace( '#/\*.*?\*/#s', '', (string) $css );
	$out = '';
	$i   = 0;
	$len = strlen( $css );
	while ( $i < $len ) {
		$brace = strpos( $css, '{', $i );
		$semi  = strpos( $css, ';', $i );
		if ( false === $brace ) {
			break; // 中かっこのない残りは捨てる
		}
		if ( false !== $semi && $semi < $brace && 0 === strpos( ltrim( substr( $css, $i, $semi - $i ) ), '@' ) ) {
			$stmt = trim( substr( $css, $i, $semi - $i + 1 ) );
			if ( ! preg_match( '/^@import/i', $stmt ) ) { // 外部の CSS の読み込みは許可しない
				$out .= $stmt . "\n";
			}
			$i = $semi + 1;
			continue;
		}
		$prelude = trim( substr( $css, $i, $brace - $i ) );
		$close   = wphe_match_brace( $css, $brace );
		$inner   = substr( $css, $brace + 1, $close - $brace - 1 );
		if ( preg_match( '/^@(media|supports|container|layer)\b/i', $prelude ) ) {
			$out .= $prelude . ' {' . wphe_scope_css( $inner ) . "}\n";
		} elseif ( 0 === strpos( $prelude, '@' ) ) {
			$out .= $prelude . ' {' . $inner . "}\n"; // @keyframes / @font-face など
		} elseif ( '' !== $prelude ) {
			$out .= implode( ', ', array_map( 'wphe_scope_selector', wphe_split_selectors( $prelude ) ) ) . ' {' . $inner . "}\n";
		}
		$i = $close + 1;
	}
	return $out;
}

/**
 * Elementor のデータを保存する。
 * Elementor は「HTML を自由に書ける権限」がない人 (投稿者など) が保存するとき、<style> を取り除く。
 * ここで保存するのは、テンプレート (管理者が作ったもの) と、wphe_clean_body で安全にした本文だけなので、
 * そのまま保存する。
 */
function wphe_save_elementor_data( $post_id, $json, $add = false ) {
	$keep = function () use ( $json ) {
		return $json;
	};
	add_filter( 'sanitize_post_meta__elementor_data_for_post', $keep, PHP_INT_MAX );
	if ( $add ) {
		add_post_meta( $post_id, '_elementor_data', wp_slash( $json ) );
	} else {
		update_post_meta( $post_id, '_elementor_data', wp_slash( $json ) );
	}
	remove_filter( 'sanitize_post_meta__elementor_data_for_post', $keep, PHP_INT_MAX );
}

/** 投稿の本文から、ツールの本文 (目印の間) を取り出す */
function wphe_body_of( $content ) {
	$s = strpos( $content, WPHE_BODY_START );
	$e = strpos( $content, WPHE_BODY_END );
	if ( false !== $s && false !== $e && $e > $s ) {
		return trim( substr( $content, $s + strlen( WPHE_BODY_START ), $e - $s - strlen( WPHE_BODY_START ) ) );
	}
	return trim( $content );
}

/** Elementor のデータから、文章を持つウィジェットの欄を (参照で) 順番に集める */
function wphe_collect_widgets( &$elements, &$out ) {
	$fields = array(
		'text-editor' => 'editor',
		'html'        => 'html',
		'shortcode'   => 'shortcode',
	);
	foreach ( $elements as &$el ) {
		if ( isset( $el['elType'] ) && 'widget' === $el['elType'] && isset( $el['widgetType'], $fields[ $el['widgetType'] ] ) ) {
			$f = $fields[ $el['widgetType'] ];
			if ( isset( $el['settings'][ $f ] ) && is_string( $el['settings'][ $f ] ) ) {
				$out[] = array(
					'type'  => $el['widgetType'],
					'value' => &$el['settings'][ $f ],
				);
			}
		}
		if ( ! empty( $el['elements'] ) && is_array( $el['elements'] ) ) {
			wphe_collect_widgets( $el['elements'], $out );
		}
	}
	unset( $el );
}

/**
 * Elementor で作られた投稿の本文を、投稿の本文 (ツールから送られたもの) に合わせる。
 * 本文のウィジェット = 目印を含むもの → なければ最初のテキストエディター → なければ最初の HTML ウィジェット
 *
 * @return string 'synced' | 'not_elementor' | 'no_body_widget'
 */
function wphe_sync_elementor( $post_id, $body = null ) {
	$raw = get_post_meta( $post_id, '_elementor_data', true );
	if ( ! $raw || 'builder' !== get_post_meta( $post_id, '_elementor_edit_mode', true ) ) {
		return 'not_elementor';
	}
	$data = is_array( $raw ) ? $raw : json_decode( $raw, true );
	if ( ! is_array( $data ) ) {
		return 'not_elementor';
	}
	$post  = get_post( $post_id );
	$body  = null === $body ? wphe_body_of( $post->post_content ) : trim( $body );
	$title = $post->post_title;

	$items = array();
	wphe_collect_widgets( $data, $items );
	$bi = null;
	foreach ( $items as $i => $it ) {
		if ( false !== strpos( $it['value'], WPHE_BODY_START ) ) {
			$bi = $i;
			break;
		}
	}
	foreach ( array( 'text-editor', 'html' ) as $type ) {
		if ( null !== $bi ) {
			break;
		}
		foreach ( $items as $i => $it ) {
			if ( $type === $it['type'] ) {
				$bi = $i;
				break;
			}
		}
	}
	if ( null === $bi ) {
		return 'no_body_widget';
	}

	// タイトル帯: 本文より前のウィジェットで最初に出てくる text="…"
	$title_done = false;
	for ( $i = 0; $i < $bi; $i++ ) {
		if ( preg_match( '/\btext="/', $items[ $i ]['value'] ) ) {
			$items[ $i ]['value'] = wphe_with_title( $items[ $i ]['value'], $title );
			$title_done           = true;
			break;
		}
	}

	// 本文: 目印があれば間だけ差し替え (WordPress 側で枠に書き足した内容は残す)。なければ見本の本文を差し替え
	$v = $items[ $bi ]['value'];
	$s = strpos( $v, WPHE_BODY_START );
	$e = strpos( $v, WPHE_BODY_END );
	if ( false !== $s && false !== $e && $e > $s ) {
		$before = substr( $v, 0, $s );
		if ( ! $title_done ) {
			$before = wphe_with_title( $before, $title );
		}
		$items[ $bi ]['value'] = $before . WPHE_BODY_START . "\n" . $body . "\n" . substr( $v, $e );
	} else {
		list( $head, , $foot ) = wphe_split( $v );
		if ( '' !== $head && ! $title_done ) {
			$head = wphe_with_title( $head, $title );
		}
		$items[ $bi ]['value'] = implode( "\n", array_filter( array( $head, WPHE_BODY_START, $body, WPHE_BODY_END, $foot ), 'strlen' ) );
	}
	unset( $items );

	wphe_save_elementor_data( $post_id, wp_json_encode( $data ) );
	// この投稿用の CSS などは Elementor が表示時に作り直す
	foreach ( array( '_elementor_css', '_elementor_element_cache', '_elementor_page_assets' ) as $k ) {
		delete_post_meta( $post_id, $k );
	}
	return 'synced';
}

// ---------- REST API ----------
add_action(
	'rest_api_init',
	function () {
		register_rest_route(
			'wp-html-editor/v1',
			'/template',
			array(
				'methods'             => 'GET',
				'permission_callback' => function () {
					return current_user_can( 'edit_posts' );
				},
				'callback'            => function () {
					list( $p, $count ) = wphe_find_template();
					if ( ! $p ) {
						return array(
							'found'          => false,
							'prefix'         => wphe_prefix(),
							'plugin_version' => WPHE_VERSION,
						);
					}
					$terms = array();
					foreach ( wphe_taxonomies() as $tax ) {
						$names = wp_get_post_terms( $p->ID, $tax->name, array( 'fields' => 'names' ) );
						if ( ! is_wp_error( $names ) && $names ) {
							$terms[ $tax->labels->name ] = $names;
						}
					}
					$thumb = (int) get_post_thumbnail_id( $p );
					return array(
						'found'          => true,
						'prefix'         => wphe_prefix(),
						'count'          => $count,
						'id'             => $p->ID,
						'title'          => $p->post_title,
						'status'         => $p->post_status,
						'modified'       => $p->post_modified_gmt,
						'content'        => $p->post_content,
						'featured_media' => $thumb,
						'featured_url'   => $thumb ? wp_get_attachment_url( $thumb ) : '',
						'terms'          => $terms,
						'has_excerpt'    => '' !== $p->post_excerpt,
						'meta_count'     => count( wphe_meta_to_copy( $p->ID ) ),
						'plugin_version' => WPHE_VERSION,
					);
				},
			)
		);

		register_rest_route(
			'wp-html-editor/v1',
			'/apply',
			array(
				'methods'             => 'POST',
				'args'                => array(
					'post_id' => array(
						'type'     => 'integer',
						'required' => true,
					),
				),
				'permission_callback' => function ( $req ) {
					return current_user_can( 'edit_post', (int) $req['post_id'] );
				},
				'callback'            => function ( $req ) {
					$post_id = (int) $req['post_id'];
					list( $tpl ) = wphe_find_template();
					if ( ! $tpl ) {
						return new WP_Error( 'wphe_no_template', 'テンプレートが見つかりません', array( 'status' => 404 ) );
					}
					if ( $tpl->ID === $post_id ) {
						return new WP_Error( 'wphe_same_post', 'テンプレート自身には適用できません', array( 'status' => 400 ) );
					}
					$copied = array();

					// カテゴリー・タグ・投稿フォーマット・独自の分類
					foreach ( wphe_taxonomies() as $tax ) {
						$ids = wp_get_object_terms( $tpl->ID, $tax->name, array( 'fields' => 'ids' ) );
						if ( is_wp_error( $ids ) || ! $ids ) {
							continue;
						}
						wp_set_object_terms( $post_id, array_map( 'intval', $ids ), $tax->name, false );
						$copied[] = $tax->labels->name . ' ' . count( $ids ) . '件';
					}

					// 抜粋・コメント設定
					$update = array(
						'ID'             => $post_id,
						'comment_status' => $tpl->comment_status,
						'ping_status'    => $tpl->ping_status,
					);
					if ( '' !== $tpl->post_excerpt && '' === get_post_field( 'post_excerpt', $post_id ) ) {
						$update['post_excerpt'] = $tpl->post_excerpt;
						$copied[]               = '抜粋';
					}
					wp_update_post( wp_slash( $update ) );

					// カスタムフィールド (SEO プラグイン・ACF・ページテンプレートなども含む)
					$n = 0;
					foreach ( wphe_meta_to_copy( $tpl->ID ) as $key => $values ) {
						delete_post_meta( $post_id, $key );
						foreach ( $values as $v ) {
							if ( '_elementor_data' === $key ) {
								wphe_save_elementor_data( $post_id, $v, true ); // テンプレートのレイアウトを崩さずに写す
							} else {
								add_post_meta( $post_id, $key, wp_slash( maybe_unserialize( $v ) ) );
							}
						}
						$n++;
					}
					if ( $n ) {
						$copied[] = "カスタムフィールド {$n}項目";
					}

					// Elementor のレイアウトを写した場合は、その中の本文を記事の本文に差し替える
					$el = wphe_sync_elementor( $post_id, isset( $req['body'] ) ? wphe_clean_body( $req['body'] ) : null );
					if ( 'synced' === $el ) {
						$copied[] = 'Elementor のレイアウト (本文は記事の内容に差し替え)';
					} elseif ( 'no_body_widget' === $el ) {
						// 本文を入れる場所が見つからない → テンプレートの見た目のまま固まらないよう、Elementor を使わない投稿にする
						delete_post_meta( $post_id, '_elementor_edit_mode' );
						$copied[] = '(Elementor の本文の場所が見つからないため、通常の投稿として作成)';
					}

					// アイキャッチ画像 (記事側で設定していないときだけ)
					$thumb = (int) get_post_thumbnail_id( $tpl );
					if ( $thumb && ! has_post_thumbnail( $post_id ) ) {
						set_post_thumbnail( $post_id, $thumb );
						$copied[] = 'アイキャッチ画像';
					}

					return array(
						'template' => $tpl->post_title,
						'copied'   => $copied,
					);
				},
			)
		);

		// 送り直したとき: Elementor の投稿なら、本文の部分を投稿の本文に合わせる
		register_rest_route(
			'wp-html-editor/v1',
			'/sync',
			array(
				'methods'             => 'POST',
				'args'                => array(
					'post_id' => array(
						'type'     => 'integer',
						'required' => true,
					),
				),
				'permission_callback' => function ( $req ) {
					return current_user_can( 'edit_post', (int) $req['post_id'] );
				},
				'callback'            => function ( $req ) {
					$body = isset( $req['body'] ) ? wphe_clean_body( $req['body'] ) : null;
					return array( 'result' => wphe_sync_elementor( (int) $req['post_id'], $body ) );
				},
			)
		);
	}
);
