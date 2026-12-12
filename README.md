# Premiere Claude Panel

An open-source **Adobe Premiere Pro UXP plugin** that adds a Claude chat panel inside Premiere. You type what you want in plain language, and Claude applies it directly in your project: razor cuts, markers, inserting/removing clips, importing media and more. All edits run through `project.executeTransaction`, so they can be undone.

> 🇹🇷 Premiere Pro içinde Claude sohbet paneli açan açık kaynak bir UXP eklentisi. Panele yazdığınız komutları Claude anlayıp doğrudan Premiere'de uygular.

## Status

🚧 **Planning stage.** No plugin code yet. Design decisions are being finalized.

## Planned features

- Built on **UXP** (Premiere Pro 25.6+), not legacy CEP/ExtendScript
- Uses Premiere's UXP API: razor (`createRazorTrackAction`), insert/overwrite, remove, markers, media import
- Undoable edits via `project.executeTransaction`

## Connection modes

Selectable from the plugin settings:

1. **API key mode** – the panel talks directly to the Claude API using tool use. This is the mode intended for general use and distribution.
2. **Subscription mode (personal use only)** – a small Node helper running on your Mac uses the Claude Agent SDK with your own Claude subscription (`claude login`). The panel connects to it over a localhost WebSocket and executes the tool calls inside Premiere. This mode is for personal use only; any distributed or commercial use must use API key mode.

## Contributing

Issues and pull requests are welcome once development starts.

## License

[MIT](LICENSE)
