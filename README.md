# Bazos-MCP

[![npm version](https://img.shields.io/npm/v/@andrijdavid/bazos-mcp.svg)](https://www.npmjs.com/package/@andrijdavid/bazos-mcp)
[![npm downloads](https://img.shields.io/npm/dm/@andrijdavid/bazos-mcp.svg)](https://www.npmjs.com/package/@andrijdavid/bazos-mcp)
[![License: AGPL-3.0](https://img.shields.io/npm/l/@andrijdavid/bazos-mcp.svg)](./LICENSE)
[![Release](https://github.com/andrijdavid/bazos-mcp/actions/workflows/release.yml/badge.svg)](https://github.com/andrijdavid/bazos-mcp/actions/workflows/release.yml)
[![Node.js](https://img.shields.io/node/v/@andrijdavid/bazos-mcp.svg)](https://nodejs.org)

MCP server for interacting with [Bazos.cz](https://www.bazos.cz), [Bazos.sk](https://www.bazos.sk), [Bazos.at](https://www.bazos.at), and [Bazos.pl](https://www.bazos.pl).



## Features

- Search ads across all sections on Czech, Slovak, Austrian, and Polish Bazos.
- Retrieve detailed ad information.
- Fetch user ratings by phone/email ID.
- Publish and delete your own ads, after a one-time SMS verification of your phone.

## Installation

```bash
npm install -g @andrijdavid/bazos-mcp
```

## Usage

Add to your MCP client configuration (e.g. Claude Desktop):

```json
{
  "mcpServers": {
    "bazos": {
      "command": "npx",
      "args": ["-y", "@andrijdavid/bazos-mcp"]
    }
  }
}
```

## Tools

### search_ads

Search ads with filters.

Arguments:
- `domain`: `"cz"`, `"sk"`, `"at"`, or `"pl"`
- `section`: Section code (e.g. `AU` for Auto)
- `query`: Search query string
- `price_from`: Minimum price
- `price_to`: Maximum price
- `sort`: `date`, `price_asc`, `price_desc`, `distance`
- `latitude` / `longitude`: Required when sort is `distance`
- `offset`: Pagination offset (multiples of 20)
- `limit`: Page size (multiples of 20, max 200)

### get_ad_detail

Get full details for an ad.

Arguments:
- `domain`: `"cz"`, `"sk"`, `"at"`, or `"pl"`
- `ad_id`: The ad ID

### get_user_ratings

Get user ratings.

Arguments:
- `domain`: `"cz"`, `"sk"`, `"at"`, or `"pl"`
- `phone`: Phone ID
- `email`: Email ID
- `offset`: Pagination offset
- `limit`: Page size

### get_categories

List the categories of a section (the category id is needed by `create_ad`).

Arguments: `domain`, `section`

### get_zip_code

Nearest zip code for a GPS position, with the `zip_code`, `latitude` and `longitude` that `create_ad` expects.

Arguments: `domain`, `latitude`, `longitude`

## Publishing ads

Bazos only accepts new ads from a verified phone. The verification is done once per domain:

1. `request_phone_verification` (`domain`, `phone_number` like `+421905123456`) - Bazos sends an SMS code.
2. `verify_phone` (`domain`, `phone_number`, `code`) - stores the token.

The token is bound to the device ID it was issued for, so the server keeps a stable device identity
and the tokens in `~/.config/bazos-mcp/session.json` (mode 600). Set `BAZOS_MCP_CONFIG_DIR` to keep
it elsewhere. If Bazos later answers 403, verify again.

### create_ad

Publishes an ad immediately. Arguments: `domain`, `section`, `category`, `title`, `description`,
`price`, `price_type` (`EXACT`, `OFFER`, `IN_TEXT`, `FREE`), `zip_code`, `latitude`, `longitude`,
`name`, `phone`, `email`, `password` (for editing or deleting the ad on the website later) and
optional `image_paths` (absolute paths to JPG, PNG or WebP files, at most 20).

### update_ad

Changes one of your ads. Pass `domain`, `ad_id` and only the fields to change (`title`,
`description`, `price`, `price_type`, `section`, `category`, `zip_code` with `latitude` and
`longitude`, `name`, `email`, `password`); the rest keeps its current value.

Bazos replaces the whole ad on edit, photos included, and drops every photo that is not sent
again. So unless you pass `image_paths` (which replaces all photos), the server downloads the
current photos and uploads them back. Bazos stores them again, so their URLs get a new `?t=`.

### delete_ad

Deletes one of your ads. Arguments: `domain`, `ad_id`

The write endpoints are the ones the official Bazos Android app uses; they are undocumented and
can change. Using them may get a phone number or IP blocked by Bazos.

## Sections

| Code | Name |
|------|------|
| AU | Auto |
| DE | Deti |
| DU | Dum a Zahrada |
| EL | Elektro |
| FO | Foto |
| HU | Hudba |
| KN | Knihy |
| MO | Mobily |
| MT | Motorky |
| NA | Nabytek |
| OB | Obleceni |
| PC | PC |
| PR | Prace |
| RE | Reality |
| SL | Sluzby |
| SP | Sport |
| ST | Stroje |
| VS | Vstupenky |
| ZV | Zvirata |
| OS | Ostatni |

## Disclaimer

This project is not affiliated with or endorsed by Bazos.cz, Bazos.sk, Bazos.at, or Bazos.pl. The author is not responsible for any consequences arising from use of this software. The code is provided "as is", without warranty of any kind.

## License

GNU AGPL-3.0. See [LICENSE](./LICENSE).
