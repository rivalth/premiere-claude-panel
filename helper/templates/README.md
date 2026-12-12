# Default title template

When a Premiere project has no title template of its own, the helper uses
`default-title.mogrt` from this folder. Until that file exists, titles are
drawn as transparent PNG images.

A `.mogrt` holds a Premiere (or After Effects) graphics project in a binary
format that only those apps write, so the default template has to be made in
Premiere once and saved here. The panel only changes the text; everything else
comes from the template.

## How to make it (Premiere 27.0, about 10 minutes)

1. Open any 1920x1080 sequence. Choose **Graphics and Titles > New Layer > Text**
   (or press the Type tool and click in the Program Monitor).
2. First text layer, the **title**:
   - Text: `Title`
   - Font: **Arial**, style **Bold** (installed on both Windows and macOS)
   - Size: **72**, color white `#FFFFFF`, left aligned
   - Shadow: on, black, opacity 75%, distance 3, size 0, blur 8
3. Second text layer, the **subtitle**, directly under the title:
   - Text: `Subtitle`
   - Font: Arial Regular, size **44**, white, left aligned
4. Optional background: **New Layer > Rectangle** behind both texts, black `#000000`,
   opacity 60%. In **Responsive Design - Position**, pin the rectangle to both
   text layers so it grows with the text.
5. Place the group in the lower third: position about x 120, y 860 (lower left,
   inside the title-safe area). Pin both text layers to the **Video Frame**
   (bottom and left) under Responsive Design so other frame sizes work.
6. Layer order in the Essential Graphics panel matters: the title must be the
   **first** text layer and the subtitle the **second**. The panel fills them in
   that order. Keep the layer names `Title` and `Subtitle`.
7. Make the clip **5 seconds** long.
8. Right-click the graphic clip in the timeline > **Export As Motion Graphics
   Template**. Name: `Default title`, destination: **Local Drive**, and save it
   as `default-title.mogrt` in this folder (`helper/templates/`).
9. Test: in the panel, ask for a title. The result should say
   "editable text (template)", and the text should be editable in the
   Essential Graphics panel. Then commit the file.

Only add a template you made yourself or have the right to share; it is
published with this open-source repository.
