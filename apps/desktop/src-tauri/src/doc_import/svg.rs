const NAMESPACE: &str = "http://www.w3.org/2000/svg";
const XLINK: &str = "http://www.w3.org/1999/xlink";
pub(super) const MAX_BYTES: u64 = 2 * 1024 * 1024;

fn is_local_reference(value: &str) -> bool {
    value.strip_prefix('#').is_some_and(|id| {
        !id.is_empty()
            && id
                .chars()
                .all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.' | ':'))
    })
}

fn safe_paint(value: &str) -> bool {
    let value = value.trim();
    if let Some(reference) = value
        .strip_prefix("url(")
        .and_then(|value| value.strip_suffix(')'))
    {
        return is_local_reference(reference.trim().trim_matches(['\'', '"']));
    }
    !value.to_ascii_lowercase().contains("url") && !value.contains(['\\', '@', '{', '}'])
}

fn safe_style(value: &str) -> bool {
    !value.contains(['\\', '@', '{', '}'])
        && value.split(';').all(|declaration| {
            declaration.trim().is_empty()
                || declaration
                    .split_once(':')
                    .is_some_and(|(property, value)| {
                        matches!(
                            property.trim(),
                            "fill"
                                | "stroke"
                                | "stroke-width"
                                | "stroke-dasharray"
                                | "stroke-linecap"
                                | "stroke-linejoin"
                                | "opacity"
                                | "fill-opacity"
                                | "stroke-opacity"
                                | "font-size"
                                | "font-family"
                                | "font-weight"
                                | "font-style"
                                | "text-anchor"
                                | "dominant-baseline"
                                | "marker-start"
                                | "marker-mid"
                                | "marker-end"
                                | "stop-color"
                                | "stop-opacity"
                                | "paint-order"
                                | "text-decoration"
                                | "letter-spacing"
                        ) && safe_paint(value)
                    })
        })
}

pub(super) fn static_svg(output: &str) -> Result<String, String> {
    if output.len() as u64 > MAX_BYTES {
        return Err("矢量图超过文件大小限制".into());
    }
    let start = output.find("<svg").ok_or("模型未返回 SVG")?;
    let end = output.rfind("</svg>").ok_or("模型返回的 SVG 不完整")? + "</svg>".len();
    let svg = output.get(start..end).ok_or("模型返回的 SVG 不完整")?;
    let document = roxmltree::Document::parse(svg).map_err(|_| "矢量图不是有效的 SVG")?;
    let root = document.root_element();
    if root.tag_name().name() != "svg" || root.tag_name().namespace() != Some(NAMESPACE) {
        return Err("矢量图缺少有效的 SVG 根元素".into());
    }
    let mut visible = false;
    for node in document.descendants() {
        if node.is_pi() {
            return Err("SVG 包含处理指令".into());
        }
        if !node.is_element() {
            continue;
        }
        let tag = node.tag_name();
        if tag.namespace() != Some(NAMESPACE)
            || !matches!(
                tag.name(),
                "svg"
                    | "g"
                    | "defs"
                    | "title"
                    | "desc"
                    | "path"
                    | "rect"
                    | "circle"
                    | "ellipse"
                    | "line"
                    | "polyline"
                    | "polygon"
                    | "text"
                    | "tspan"
                    | "linearGradient"
                    | "radialGradient"
                    | "stop"
                    | "clipPath"
                    | "mask"
                    | "marker"
                    | "pattern"
                    | "symbol"
                    | "use"
            )
        {
            return Err("SVG 包含不支持的图形元素".into());
        }
        visible |= matches!(
            tag.name(),
            "path"
                | "rect"
                | "circle"
                | "ellipse"
                | "line"
                | "polyline"
                | "polygon"
                | "text"
                | "use"
        ) && node.ancestors().skip(1).all(|parent| {
            !matches!(
                parent.tag_name().name(),
                "defs" | "symbol" | "marker" | "clipPath" | "mask" | "pattern"
            )
        });
        for attr in node.attributes() {
            let name = attr.name();
            let value = attr.value();
            let allowed = match (attr.namespace(), name) {
                (None | Some(XLINK), "href") => is_local_reference(value),
                (Some("http://www.w3.org/XML/1998/namespace"), "space" | "lang") => true,
                (None, "style") => safe_style(value),
                (
                    None,
                    "fill" | "stroke" | "clip-path" | "mask" | "marker-start" | "marker-mid"
                    | "marker-end",
                ) => safe_paint(value),
                (None, name) if name.starts_with("data-") || name.starts_with("aria-") => true,
                (None, name) => {
                    matches!(
                        name,
                        "id" | "role"
                            | "viewBox"
                            | "preserveAspectRatio"
                            | "version"
                            | "x"
                            | "y"
                            | "x1"
                            | "y1"
                            | "x2"
                            | "y2"
                            | "dx"
                            | "dy"
                            | "width"
                            | "height"
                            | "r"
                            | "cx"
                            | "cy"
                            | "rx"
                            | "ry"
                            | "d"
                            | "points"
                            | "transform"
                            | "opacity"
                            | "display"
                            | "visibility"
                            | "stroke-width"
                            | "stroke-dasharray"
                            | "stroke-dashoffset"
                            | "stroke-linecap"
                            | "stroke-linejoin"
                            | "stroke-miterlimit"
                            | "stroke-opacity"
                            | "fill-opacity"
                            | "fill-rule"
                            | "clip-rule"
                            | "paint-order"
                            | "vector-effect"
                            | "font-family"
                            | "font-size"
                            | "font-weight"
                            | "font-style"
                            | "text-anchor"
                            | "dominant-baseline"
                            | "alignment-baseline"
                            | "baseline-shift"
                            | "text-decoration"
                            | "textLength"
                            | "lengthAdjust"
                            | "letter-spacing"
                            | "rotate"
                            | "gradientUnits"
                            | "gradientTransform"
                            | "spreadMethod"
                            | "fx"
                            | "fy"
                            | "fr"
                            | "offset"
                            | "stop-color"
                            | "stop-opacity"
                            | "markerWidth"
                            | "markerHeight"
                            | "markerUnits"
                            | "orient"
                            | "refX"
                            | "refY"
                            | "clipPathUnits"
                            | "maskUnits"
                            | "maskContentUnits"
                            | "patternUnits"
                            | "patternContentUnits"
                            | "patternTransform"
                    ) && safe_paint(value)
                }
                _ => false,
            };
            if !allowed {
                return Err("SVG 包含交互内容或外部引用".into());
            }
        }
    }
    if !visible {
        return Err("模型生成了空白 SVG".into());
    }
    Ok(svg.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retains_local_markers_and_editable_labels() {
        let svg = r##"<svg xmlns="http://www.w3.org/2000/svg"><defs><marker id="a"><path d="M0 0L2 2"/></marker></defs><path d="M0 0L8 8" marker-end="url(#a)"/><text x="4" y="5">节点</text></svg>"##;
        assert_eq!(static_svg(&format!("```svg\n{svg}\n```")).unwrap(), svg);
    }

    #[test]
    fn rejects_scripts_external_resources_and_empty_images() {
        for body in [
            "<script>alert(1)</script>",
            "<image href='https://example.com/a.png'/>",
            "<rect onclick='x()'/>",
            "<use href='https://example.com/file.svg#id'/>",
            "<path fill='url(https://example.com/paint)'/>",
            "<rect filter='url(https://example.com/paint#filter)'/>",
            "<rect style='fill:u\\72l(https://example.com)'/>",
            "<defs><rect/></defs>",
        ] {
            assert!(
                static_svg(&format!("<svg xmlns='{NAMESPACE}'>{body}</svg>")).is_err(),
                "{body}"
            );
        }
    }
}
