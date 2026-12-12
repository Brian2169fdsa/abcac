# Vendored webfonts

These five `.woff2` files are committed on purpose. They used to be fetched from
Google Fonts at build time by `next/font/google`, and that made every `next build`
depend on a third-party network request:

    An error occurred in `next/font`.
    TypeError: Cannot read properties of null (reading '1')
        at .../@next/font/dist/google/loader.js:112:78

That stack is the loader's regex failing on a response that was not CSS — a
throttled or failed fetch, not a problem in our code. It took CI down on three
unrelated pull requests at once on 2026-12-12, each with a diff that touched no
layout or font file. `next/font/local` reads these files off disk instead, so the
build no longer talks to the network and cannot fail this way again.

## What each file is

| File | Family | Weight | Subset |
| --- | --- | --- | --- |
| `poppins-latin-400.woff2` | Poppins v24 | 400 | latin |
| `poppins-latin-500.woff2` | Poppins v24 | 500 | latin |
| `poppins-latin-600.woff2` | Poppins v24 | 600 | latin |
| `poppins-latin-700.woff2` | Poppins v24 | 700 | latin |
| `inter-latin-variable.woff2` | Inter v21 | 400-600 (variable) | latin |

Poppins is static, so each weight is its own file. Inter v21 is a *variable*
font: Google serves one file per subset covering the whole weight axis, and the
URL for weights 400, 500 and 600 is byte-identical — hence one file with a
`"400 600"` range rather than three copies. These are the latin subsets only,
matching the `subsets: ["latin"]` the previous `next/font/google` call requested.

## Replacing or adding a weight

Ask Google for the CSS with a browser User-Agent (it serves `woff2` only to
browsers), then take the URL under the `/* latin */` comment:

    curl -A "Mozilla/5.0 ... Chrome/120.0.0.0 Safari/537.36" \
      "https://fonts.googleapis.com/css2?family=Poppins:wght@400&display=swap"

Save the file here and add it to the `src` array in `src/app/layout.tsx`.

## Licence

Both families are licensed under the SIL Open Font License 1.1, which permits
redistribution in a bundle like this one. The full licence text for each is
alongside these files, as the OFL requires:

- `OFL-Poppins.txt` — Copyright 2020 The Poppins Project Authors
- `OFL-Inter.txt` — Copyright 2020 The Inter Project Authors
