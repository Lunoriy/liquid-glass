import colorsys, json, os, sys
raw, data, firefox, config = sys.argv[1:5]
if raw == "off":
    a = b = "#ffffff"; dark = "#12161f"
else:
    c = json.loads(raw)["colors"]; c = c.get("dark", c)
    pick = lambda k: c[k] if isinstance(c[k], str) else c[k]["dark"]
    a, b = pick("primary"), pick("tertiary")
    r, g, bl = (int(a[i:i+2], 16) / 255 for i in (1, 3, 5)); h, _, s = colorsys.rgb_to_hls(r, g, bl)
    dark = "#%02x%02x%02x" % tuple(round(v * 255) for v in colorsys.hls_to_rgb(h, .11, min(s, .5)))
rgba = lambda f, o: "rgba(%d,%d,%d,%s)" % (*(int(f[i:i+2], 16) for i in (1, 3, 5)), o)
def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path + ".new", "w") as f: f.write(text)
    os.replace(path + ".new", path)
head = "/* made by accent/accent.sh, do not edit by hand */\n"
if raw != "off":
    write(f"{data}/accent.css", head + f"""
.calendar .calendar-today, .calendar .calendar-today:hover, .calendar .calendar-today:focus, .calendar .calendar-today:selected {{ background-color: {a} !important; color: {dark} !important; }}
.toggle-switch:checked {{ background-color: {a} !important; }}
.toggle-switch:checked .handle, .toggle-switch:checked StBin {{ background-color: {dark} !important; }}
""")
white = raw == "off"
write(f"{firefox}/accent.css", head + ("" if white else f"""
:root {{
  --color-accent-primary: {a} !important; --color-accent-primary-hover: {rgba(a, .85)} !important; --color-accent-primary-active: {rgba(a, .7)} !important;
  --button-background-color-primary: {a} !important; --button-background-color-primary-hover: {rgba(a, .85)} !important; --button-background-color-primary-active: {rgba(a, .7)} !important;
  --button-text-color-primary: {dark} !important; --button-text-color-primary-hover: {dark} !important; --button-text-color-primary-active: {dark} !important;
  --focus-outline-color: {a} !important; --link-color: {a} !important; --link-color-hover: {b} !important; --toolbar-field-border-color-focus: {rgba(a, .6)} !important;
  --tab-selected-bgcolor: {rgba(a, .24)} !important;
}}
"""))
write(f"{config}/gtk-4.0/accent.css", head + (":root { --accent-color: #fff; --accent-bg-color: rgba(255,255,255,0.90); --accent-fg-color: #12161f; }\n" if white else f":root {{ --accent-color: {a}; --accent-bg-color: {a}; --accent-fg-color: {dark}; }}\n"))
write(f"{config}/gtk-3.0/accent.css", head + ("@define-color glass_accent rgba(255,255,255,0.88);\n@define-color glass_dark #12161f;\n" if white else f"@define-color glass_accent {a};\n@define-color glass_dark {dark};\n"))
print(f"Accent {a}, second color {b}, text on it {dark}")
