# Themes

Open View ▸ Theme in the editor or in the node window. When you move the pointer (or `↑` / `↓`)
over a theme, both windows show it. Click it (or push `Enter`) to keep it. shinui saves it as
`theme` in `~/.config/shinui/config.toml` for the next start. Close the menu without a choice to
go back to the theme that you had.

The first theme, `shinui`, has shinui's own colours. The other themes are catppuccin-mocha,
catppuccin-latte, catppuccin-frappe, catppuccin-macchiato, nord, dracula, gruvbox-dark,
gruvbox-light, tokyo-night, tokyo-night-day, rose-pine, rose-pine-moon, rose-pine-dawn, one-dark,
magenta-geode, coral-sunset, lavender-fields-forever, vt100 and vt52. The Catppuccin palettes
come from [Catppuccin](https://catppuccin.com) (MIT license). The others come from
[tideui](https://github.com/allisonhere/tideui) by Allie Bayless (MIT license). For those,
shinui mixes the shades between the background and the text from their colours.

The cables, ports and process names use the colours of the theme. The heatmap waveform
(View ▸ Gradient) keeps its own green, yellow and red in every theme.

## Theme files

You can add your own themes. Each file `~/.config/shinui/themes/NAME.toml` is the theme `NAME`.
It shows at the end of View ▸ Theme, with "(file)" after its name. A theme file has these
colours, as `#RRGGBB`:

```toml
background = "#1e1e2e" # required: the main area
panel      = "#181825" # required: sidebars, menus, the status line
sunken     = "#11111b" # required: the canvas, inputs
surface    = "#313244" # required: buttons, fields
hover      = "#45475a" # required: a button or row under the pointer
raised     = "#585b70" # required: pressed buttons, scrollbars
border     = "#6c7086" # required
dimmed     = "#7f849c" # required: faint text
secondary  = "#a6adc8" # required: secondary text
foreground = "#cdd6f4" # required: text
accent     = "#89dceb" # required: the waveform, audio cables, focus
highlight  = "#fab387" # spectral cables, active items
warning    = "#f9e2af" # the cursor, envelopes, "needs render"
success    = "#a6e3a1" # done, pitch curves
error      = "#f38ba8" # errors
special    = "#cba6f7" # formants, Praat processes
blue       = "#89b4fa" # CDP processes
teal       = "#94e2d5" # Airwindows processes
pink       = "#f5c2e7" # built-in processes
lavender   = "#b4befe" # picture cables
```

`install.sh` makes that folder and puts the example [themes/everforest-dark.toml](themes/everforest-dark.toml)
in it. With Noctalia installed, it also offers to set up the template below.

A colour that you leave out is shinui's own, moved lighter or darker until you can read it on
your background. The name of a theme file can't be the name of a preset theme. If a file has an
error, the editor's status line shows it. A file with an error keeps the colours it had, because
a program may be in the middle of writing it.

shinui watches the theme folder. When a file changes or is added, both windows show the new
colours at once. shinui also reads the folder again when it gets `SIGUSR2`, for example from
`pkill -USR2 -x shinui`. If the theme in `config.toml` was missing or broken at the start, shinui
goes back to it when its file is there.

So a program that makes colour schemes from your wallpaper or your desktop can write the file
from a template, and shinui follows it. For example, for [Noctalia](https://noctalia.dev), copy
[themes/noctalia.toml](themes/noctalia.toml) to `~/.config/noctalia/templates/shinui.toml` and
add a user template to the Noctalia config:

```toml
[theme.templates.user.shinui]
input_path  = "templates/shinui.toml"
output_path = "~/.config/shinui/themes/noctalia.toml"
```

Then run `noctalia msg templates-apply` once, and pick `noctalia` in View ▸ Theme.
