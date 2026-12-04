import unittest

from run import docling_pages, score_page, summarize


class OcrEvaluationTest(unittest.TestCase):
    def test_docling_bottom_origin_and_caption_links(self):
        source = {
            "page_no": 1,
            "bbox": {
                "l": 10,
                "r": 70,
                "t": 180,
                "b": 100,
                "coord_origin": "BOTTOMLEFT",
            },
        }
        doc = {
            "pages": {"1": {"size": {"width": 100, "height": 200}}},
            "body": {
                "self_ref": "#/body",
                "children": [{"$ref": "#/pictures/0"}, {"$ref": "#/texts/0"}],
            },
            "pictures": [
                {
                    "self_ref": "#/pictures/0",
                    "label": "picture",
                    "children": [{"$ref": "#/texts/0"}],
                    "captions": [{"$ref": "#/texts/0"}],
                    "prov": [source],
                }
            ],
            "texts": [
                {
                    "self_ref": "#/texts/0",
                    "label": "caption",
                    "text": "Figure 1.",
                    "prov": [
                        {"page_no": 1, "bbox": {"l": 10, "r": 70, "t": 110, "b": 120}}
                    ],
                }
            ],
        }
        picture, caption = docling_pages(doc)[0]
        self.assertEqual(picture["kind"], "picture")
        self.assertAlmostEqual(picture["box"][1], 0.1)
        self.assertEqual(picture["box"][3], 0.5)
        self.assertEqual(caption["box"], [0.1, 0.55, 0.7, 0.6])
        self.assertEqual(caption["captionOf"], picture["id"])

    def test_text_order_is_scored_separately_from_transcription_and_crop(self):
        left = {
            "id": "l",
            "kind": "heading",
            "text": "左栏正文",
            "box": [0.1, 0.2, 0.3, 0.25],
        }
        right = {
            "id": "r",
            "kind": "paragraph",
            "text": "right column",
            "box": [0.6, 0.2, 0.8, 0.25],
        }
        figure = {"id": "f", "kind": "picture", "box": [0.1, 0.4, 0.3, 0.65]}
        caption = {
            "id": "c",
            "kind": "caption",
            "text": "图一",
            "box": [0.1, 0.67, 0.3, 0.7],
            "captionOf": "f",
        }
        expected = [left, figure, caption, right]
        clipped = dict(figure, box=[0.1, 0.4, 0.2, 0.65])
        scored = score_page(expected, [right, left, clipped, caption])
        self.assertEqual(scored["blockEdits"], 0)
        self.assertGreater(scored["orderedEdits"], 0)
        self.assertEqual(scored["inversions"], 2)
        self.assertEqual(scored["matchedHeadings"], 1)
        self.assertEqual(scored["crops"][0]["coverage"], 0.5)
        self.assertEqual(scored["crops"][0]["attachedCaptions"], 1)
        self.assertFalse(scored["crops"][0]["overlapsOtherText"])
        summary = summarize([{"pages": [scored]}])
        self.assertEqual(summary["crops"]["picture"]["withFullEdges"], 0)
        self.assertEqual(summary["attachedCaptions"], 1)


if __name__ == "__main__":
    unittest.main()
