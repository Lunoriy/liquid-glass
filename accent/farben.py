import colorsys, json, os, sys
roh, daten, firefox, konfig = sys.argv[1:5]
if roh == "aus":
    a = b = "#ffffff"; dunkel = "#12161f"
else:
    c = json.loads(roh)["colors"]; c = c.get("dark", c)
    hol = lambda k: c[k] if isinstance(c[k], str) else c[k]["dark"]
    a, b = hol("primary"), hol("tertiary")
    r, g, bl = (int(a[i:i+2], 16) / 255 for i in (1, 3, 5)); h, _, s = colorsys.rgb_to_hls(r, g, bl)
    dunkel = "#%02x%02x%02x" % tuple(round(v * 255) for v in colorsys.hls_to_rgb(h, .11, min(s, .5)))
rgba = lambda f, o: "rgba(%d,%d,%d,%s)" % (*(int(f[i:i+2], 16) for i in (1, 3, 5)), o)
def schreib(pfad, text):
    os.makedirs(os.path.dirname(pfad), exist_ok=True)
    with open(pfad + ".neu", "w") as f: f.write(text)
    os.replace(pfad + ".neu", pfad)
kopf = "/* erzeugt von liquid-glass/farben/farben.sh, nicht von Hand aendern */\n"
if roh != "aus":
    schreib(f"{daten}/farben.css", kopf + f"""
.calendar .calendar-today, .calendar .calendar-today:hover, .calendar .calendar-today:focus, .calendar .calendar-today:selected {{ background-color: {a} !important; color: {dunkel} !important; }}
.toggle-switch:checked {{ background-color: {a} !important; }}
.toggle-switch:checked .handle, .toggle-switch:checked StBin {{ background-color: {dunkel} !important; }}
""")
weiss = roh == "aus"
schreib(f"{firefox}/farben.css", kopf + ("" if weiss else f"""
:root {{
  --color-accent-primary: {a} !important; --color-accent-primary-hover: {rgba(a, .85)} !important; --color-accent-primary-active: {rgba(a, .7)} !important;
  --button-background-color-primary: {a} !important; --button-background-color-primary-hover: {rgba(a, .85)} !important; --button-background-color-primary-active: {rgba(a, .7)} !important;
  --button-text-color-primary: {dunkel} !important; --button-text-color-primary-hover: {dunkel} !important; --button-text-color-primary-active: {dunkel} !important;
  --focus-outline-color: {a} !important; --link-color: {a} !important; --link-color-hover: {b} !important; --toolbar-field-border-color-focus: {rgba(a, .6)} !important;
  --tab-selected-bgcolor: {rgba(a, .24)} !important; --gut: {a} !important;
}}
"""))
schreib(f"{konfig}/gtk-4.0/farben.css", kopf + (":root { --accent-color: #fff; --accent-bg-color: rgba(255,255,255,0.90); --accent-fg-color: #12161f; }\n" if weiss else f":root {{ --accent-color: {a}; --accent-bg-color: {a}; --accent-fg-color: {dunkel}; }}\n"))
schreib(f"{konfig}/gtk-3.0/farben.css", kopf + ("@define-color glas_akzent rgba(255,255,255,0.88);\n@define-color glas_dunkel #12161f;\n" if weiss else f"@define-color glas_akzent {a};\n@define-color glas_dunkel {dunkel};\n"))
print(f"Akzent {a}, zweite Farbe {b}, Text darauf {dunkel}")
