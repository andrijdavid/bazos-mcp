// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2024 Andrij David <andrijdavid@gmail.com>

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { BazosClient, MAX_IMAGES } from './bazos-client.js';
import { SECTIONS, SORT_TYPES, DEFAULTS } from './config.js';
import type { Domain } from './config.js';
import { PRICE_TYPES } from './types.js';
import type { AdChanges, NewAd, PriceType } from './types.js';
import { validateOffset, validateLimit, isValidSection, isValidSort } from './utils.js';

const SECTION_DESCRIPTION = Object.entries(SECTIONS)
  .map(([code, name]) => `${code} = ${name}`)
  .join('\n');

const SORT_DESCRIPTION = SORT_TYPES.join(', ');

const DOMAIN_PROPERTY = {
  type: 'string',
  enum: ['cz', 'sk', 'at', 'pl'],
  description: 'Domain: cz, sk, at, or pl',
};

const NEW_AD_TEXT_FIELDS = [
  'title',
  'description',
  'category',
  'price',
  'zip_code',
  'latitude',
  'longitude',
  'name',
  'phone',
  'email',
  'password',
] as const;

const UPDATE_TEXT_FIELDS = [
  'title',
  'description',
  'category',
  'price',
  'zip_code',
  'latitude',
  'longitude',
  'name',
  'email',
  'password',
] as const;

type ToolResult = { content: { type: 'text'; text: string }[]; isError?: boolean };

function textResult(value: unknown): ToolResult {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  return { content: [{ type: 'text', text }] };
}

function errorResult(text: string): ToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

function isDomain(value: unknown): value is Domain {
  return typeof value === 'string' && ['cz', 'sk', 'at', 'pl'].includes(value);
}

function stringArg(args: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = args?.[key];
  if (value === undefined || value === null) return undefined;
  const text = String(value).trim();
  return text === '' ? undefined : text;
}

export function createServer(client: BazosClient = new BazosClient()): Server {
  const server = new Server(
    {
      name: '@andrijdavid/bazos-mcp',
      version: '0.1.4',
    },
    {
      capabilities: {
        tools: {},
      },
    }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return {
      tools: [
        {
          name: 'search_ads',
          description:
            'Search ads on Bazos.cz, Bazos.sk, Bazos.at, or Bazos.pl. ' +
            'Returns a list of ads matching the criteria.',
          inputSchema: {
            type: 'object',
            properties: {
              domain: {
                type: 'string',
                enum: ['cz', 'sk', 'at', 'pl'],
                description: 'Domain to search: cz, sk, at, or pl',
              },
              section: {
                type: 'string',
                description: `Section code. Available:\n${SECTION_DESCRIPTION}`,
              },
              query: {
                type: 'string',
                description: 'Search query string',
              },
              price_from: {
                type: 'number',
                description: 'Minimum price',
              },
              price_to: {
                type: 'number',
                description: 'Maximum price',
              },
              sort: {
                type: 'string',
                description: `Sort type. Available: ${SORT_DESCRIPTION}. For distance, provide latitude and longitude.`,
              },
              latitude: {
                type: 'number',
                description: 'Latitude (required when sort is distance)',
              },
              longitude: {
                type: 'number',
                description: 'Longitude (required when sort is distance)',
              },
              offset: {
                type: 'number',
                description: `Offset for pagination. Default: ${DEFAULTS.offset}. Must be a multiple of 20.`,
              },
              limit: {
                type: 'number',
                description: `Limit for pagination. Default: ${DEFAULTS.limit}. Must be a multiple of 20 up to 200.`,
              },
            },
            required: ['domain'],
          },
        },
        {
          name: 'get_ad_detail',
          description: 'Get detailed information about a specific ad by its ID.',
          inputSchema: {
            type: 'object',
            properties: {
              domain: {
                type: 'string',
                enum: ['cz', 'sk', 'at', 'pl'],
                description: 'Domain: cz, sk, at, or pl',
              },
              ad_id: {
                type: 'string',
                description: 'The ad ID',
              },
            },
            required: ['domain', 'ad_id'],
          },
        },
        {
          name: 'get_user_ratings',
          description: 'Get user ratings by phone ID and/or email ID.',
          inputSchema: {
            type: 'object',
            properties: {
              domain: {
                type: 'string',
                enum: ['cz', 'sk', 'at', 'pl'],
                description: 'Domain: cz, sk, at, or pl',
              },
              phone: {
                type: 'string',
                description: 'Phone ID of the user',
              },
              email: {
                type: 'string',
                description: 'Email ID of the user',
              },
              offset: {
                type: 'number',
                description: `Offset for pagination. Default: ${DEFAULTS.offset}.`,
              },
              limit: {
                type: 'number',
                description: `Limit for pagination. Default: ${DEFAULTS.limit}.`,
              },
            },
            required: ['domain'],
          },
        },
        {
          name: 'get_categories',
          description:
            'List the categories of a section. The category id is required by create_ad.',
          inputSchema: {
            type: 'object',
            properties: {
              domain: DOMAIN_PROPERTY,
              section: {
                type: 'string',
                description: `Section code. Available:\n${SECTION_DESCRIPTION}`,
              },
            },
            required: ['domain', 'section'],
          },
        },
        {
          name: 'get_zip_code',
          description:
            'Find the zip code nearest to a GPS position. Returns zip_code, city, latitude and ' +
            'longitude in the exact form create_ad expects.',
          inputSchema: {
            type: 'object',
            properties: {
              domain: DOMAIN_PROPERTY,
              latitude: { type: 'number', description: 'Latitude' },
              longitude: { type: 'number', description: 'Longitude' },
            },
            required: ['domain', 'latitude', 'longitude'],
          },
        },
        {
          name: 'request_phone_verification',
          description:
            'Start the phone verification that Bazos requires before creating or deleting ads. ' +
            'Bazos sends an SMS code to the phone; ask the user for it and pass it to verify_phone. ' +
            'The verification is stored locally and survives restarts, so call this only when ' +
            'create_ad or delete_ad reports that the phone is not verified.',
          inputSchema: {
            type: 'object',
            properties: {
              domain: DOMAIN_PROPERTY,
              phone_number: {
                type: 'string',
                description: 'Phone number with country code, e.g. +421905123456',
              },
            },
            required: ['domain', 'phone_number'],
          },
        },
        {
          name: 'verify_phone',
          description:
            'Finish the phone verification with the SMS code the user received. Never guess the code.',
          inputSchema: {
            type: 'object',
            properties: {
              domain: DOMAIN_PROPERTY,
              phone_number: {
                type: 'string',
                description: 'The same phone number passed to request_phone_verification',
              },
              code: { type: 'string', description: 'The code from the SMS' },
            },
            required: ['domain', 'phone_number', 'code'],
          },
        },
        {
          name: 'create_ad',
          description:
            'Publish a new ad on Bazos. The ad goes live immediately and publicly. Before calling, ' +
            'show the user the complete ad (every field and the image list) and wait for their ' +
            'explicit approval. Get the category id from get_categories and zip_code, latitude and ' +
            'longitude from get_zip_code. Requires a verified phone (see request_phone_verification).',
          inputSchema: {
            type: 'object',
            properties: {
              domain: DOMAIN_PROPERTY,
              section: {
                type: 'string',
                description: `Section code. Available:\n${SECTION_DESCRIPTION}`,
              },
              category: { type: 'string', description: 'Category id from get_categories' },
              title: { type: 'string', description: 'Ad title' },
              description: { type: 'string', description: 'Ad text' },
              price: {
                type: 'string',
                description: 'Price as a whole number in local currency, e.g. "150". Use "0" unless price_type is EXACT.',
              },
              price_type: {
                type: 'string',
                enum: [...PRICE_TYPES],
                description:
                  'EXACT = fixed price, OFFER = make an offer, IN_TEXT = price in the text, FREE = for free',
              },
              zip_code: { type: 'string', description: 'Zip code as returned by get_zip_code, e.g. "811 01"' },
              latitude: { type: 'string', description: 'Latitude from get_zip_code' },
              longitude: { type: 'string', description: 'Longitude from get_zip_code' },
              name: { type: 'string', description: 'Seller name shown in the ad' },
              phone: { type: 'string', description: 'Seller phone with country code, the verified one' },
              email: { type: 'string', description: 'Seller email' },
              password: {
                type: 'string',
                description:
                  'Password for editing or deleting the ad on the website later. Must come from the user, never invent it.',
              },
              image_paths: {
                type: 'array',
                items: { type: 'string' },
                description: `Absolute paths to local JPG, PNG or WebP images, at most ${MAX_IMAGES}. The first one is the main photo.`,
              },
            },
            required: ['domain', 'section', 'category', 'title', 'description', 'price', 'price_type',
              'zip_code', 'latitude', 'longitude', 'name', 'phone', 'email', 'password'],
          },
        },
        {
          name: 'update_ad',
          description:
            'Change one of the user\'s own ads. Pass only the fields to change; everything else ' +
            'keeps its current value. Photos are kept as they are unless image_paths is given, ' +
            'which replaces all photos. The change is public immediately: show the user exactly ' +
            'what will change and wait for their approval. Requires a verified phone.',
          inputSchema: {
            type: 'object',
            properties: {
              domain: DOMAIN_PROPERTY,
              ad_id: { type: 'string', description: 'The ad ID' },
              title: { type: 'string', description: 'New title' },
              description: { type: 'string', description: 'New ad text (the whole text, not a diff)' },
              price: { type: 'string', description: 'New price as a whole number' },
              price_type: {
                type: 'string',
                enum: [...PRICE_TYPES],
                description:
                  'EXACT = fixed price, OFFER = make an offer, IN_TEXT = price in the text, FREE = for free',
              },
              section: {
                type: 'string',
                description: `New section code. Available:\n${SECTION_DESCRIPTION}`,
              },
              category: { type: 'string', description: 'New category id from get_categories' },
              zip_code: { type: 'string', description: 'New zip code from get_zip_code' },
              latitude: { type: 'string', description: 'Latitude from get_zip_code, together with zip_code' },
              longitude: { type: 'string', description: 'Longitude from get_zip_code, together with zip_code' },
              name: { type: 'string', description: 'New seller name' },
              email: { type: 'string', description: 'New seller email' },
              password: { type: 'string', description: 'New ad password, only when the user asks for it' },
              image_paths: {
                type: 'array',
                items: { type: 'string' },
                description:
                  `Replaces ALL photos with these local JPG, PNG or WebP files, at most ${MAX_IMAGES}. ` +
                  'Leave out to keep the current photos.',
              },
            },
            required: ['domain', 'ad_id'],
          },
        },
        {
          name: 'delete_ad',
          description:
            'Delete one of the user\'s own ads by its id. Confirm with the user first. ' +
            'Requires a verified phone.',
          inputSchema: {
            type: 'object',
            properties: {
              domain: DOMAIN_PROPERTY,
              ad_id: { type: 'string', description: 'The ad ID' },
            },
            required: ['domain', 'ad_id'],
          },
        },
      ],
    };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;

    try {
      if (name === 'search_ads') {
        const domain = (args?.domain as string) as Domain;
        const section = args?.section as string | undefined;
        const query = args?.query as string | undefined;
        const priceFrom = args?.price_from as number | undefined;
        const priceTo = args?.price_to as number | undefined;
        const sort = args?.sort as string | undefined;
        const latitude = args?.latitude as number | undefined;
        const longitude = args?.longitude as number | undefined;
        const offset = args?.offset as number | undefined;
        const limit = args?.limit as number | undefined;

        if (!domain || !['cz', 'sk', 'at', 'pl'].includes(domain)) {
          return {
            content: [
              {
                type: 'text',
                text: 'Invalid domain. Use "cz", "sk", "at", or "pl".',
              },
            ],
            isError: true,
          };
        }

        const searchParams = {
          offset: offset !== undefined ? validateOffset(offset) : DEFAULTS.offset,
          limit: limit !== undefined ? validateLimit(limit) : DEFAULTS.limit,
          query,
          price_from: priceFrom,
          price_to: priceTo,
          latitude,
          longitude,
        };

        if (section && isValidSection(section)) {
          Object.assign(searchParams, { section });
        }

        if (sort && isValidSort(sort)) {
          Object.assign(searchParams, { sort });
        }

        const ads = await client.searchAds(domain, searchParams);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(ads, null, 2),
            },
          ],
        };
      }

      if (name === 'get_ad_detail') {
        const domain = (args?.domain as string) as Domain;
        const adId = args?.ad_id as string;

        if (!domain || !['cz', 'sk', 'at', 'pl'].includes(domain)) {
          return {
            content: [
              {
                type: 'text',
                text: 'Invalid domain. Use "cz", "sk", "at", or "pl".',
              },
            ],
            isError: true,
          };
        }

        if (!adId) {
          return {
            content: [
              {
                type: 'text',
                text: 'Missing ad_id.',
              },
            ],
            isError: true,
          };
        }

        const detail = await client.getAdDetail(domain, adId);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(detail, null, 2),
            },
          ],
        };
      }

      if (name === 'get_user_ratings') {
        const domain = (args?.domain as string) as Domain;
        const phone = args?.phone as string | undefined;
        const email = args?.email as string | undefined;
        const offset = args?.offset as number | undefined;
        const limit = args?.limit as number | undefined;

        if (!domain || !['cz', 'sk', 'at', 'pl'].includes(domain)) {
          return {
            content: [
              {
                type: 'text',
                text: 'Invalid domain. Use "cz", "sk", "at", or "pl".',
              },
            ],
            isError: true,
          };
        }

        const ratings = await client.getUserRatings(domain, {
          offset: offset !== undefined ? validateOffset(offset) : DEFAULTS.offset,
          limit: limit !== undefined ? validateLimit(limit) : DEFAULTS.limit,
          phone,
          email,
        });
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(ratings, null, 2),
            },
          ],
        };
      }

      if (name === 'get_categories') {
        if (!isDomain(args?.domain)) return errorResult('Invalid domain. Use "cz", "sk", "at", or "pl".');
        const section = stringArg(args, 'section');
        if (!section || !isValidSection(section)) return errorResult('Invalid or missing section code.');
        return textResult(await client.getCategories(args.domain, section));
      }

      if (name === 'get_zip_code') {
        if (!isDomain(args?.domain)) return errorResult('Invalid domain. Use "cz", "sk", "at", or "pl".');
        const latitude = Number(args?.latitude);
        const longitude = Number(args?.longitude);
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
          return errorResult('Missing or invalid latitude/longitude.');
        }
        return textResult(await client.getZipCodes(args.domain, latitude, longitude));
      }

      if (name === 'request_phone_verification') {
        if (!isDomain(args?.domain)) return errorResult('Invalid domain. Use "cz", "sk", "at", or "pl".');
        const phone = stringArg(args, 'phone_number');
        if (!phone) return errorResult('Missing phone_number.');
        const result = await client.requestPhoneVerification(args.domain, phone);
        return textResult({
          result,
          next_step: 'Ask the user for the SMS code and call verify_phone with it.',
        });
      }

      if (name === 'verify_phone') {
        if (!isDomain(args?.domain)) return errorResult('Invalid domain. Use "cz", "sk", "at", or "pl".');
        const phone = stringArg(args, 'phone_number');
        const code = stringArg(args, 'code');
        if (!phone || !code) return errorResult('Missing phone_number or code.');
        return textResult(await client.verifyPhone(args.domain, phone, code));
      }

      if (name === 'create_ad') {
        if (!isDomain(args?.domain)) return errorResult('Invalid domain. Use "cz", "sk", "at", or "pl".');

        const section = stringArg(args, 'section');
        if (!section || !isValidSection(section)) return errorResult('Invalid or missing section code.');

        const priceType = stringArg(args, 'price_type')?.toUpperCase();
        if (!priceType || !(PRICE_TYPES as readonly string[]).includes(priceType)) {
          return errorResult(`Invalid price_type. Use one of: ${PRICE_TYPES.join(', ')}.`);
        }

        const fields = Object.fromEntries(NEW_AD_TEXT_FIELDS.map((key) => [key, stringArg(args, key)]));
        const missing = NEW_AD_TEXT_FIELDS.filter((key) => fields[key] === undefined);
        if (missing.length > 0) return errorResult(`Missing required fields: ${missing.join(', ')}.`);

        const rawImages = args?.image_paths;
        if (rawImages !== undefined && !Array.isArray(rawImages)) {
          return errorResult('image_paths must be an array of file paths.');
        }
        const imagePaths = (rawImages ?? []).map(String);

        const ad = { ...fields, section, price_type: priceType as PriceType } as NewAd;
        const result = await client.createAd(args.domain, ad, imagePaths);
        return textResult({ created: true, result });
      }

      if (name === 'update_ad') {
        if (!isDomain(args?.domain)) return errorResult('Invalid domain. Use "cz", "sk", "at", or "pl".');
        const adId = stringArg(args, 'ad_id');
        if (!adId) return errorResult('Missing ad_id.');

        const changes: AdChanges = {};
        for (const key of UPDATE_TEXT_FIELDS) {
          const value = stringArg(args, key);
          if (value !== undefined) changes[key] = value;
        }

        const section = stringArg(args, 'section');
        if (section !== undefined) {
          if (!isValidSection(section)) return errorResult('Invalid section code.');
          changes.section = section;
        }

        const priceType = stringArg(args, 'price_type')?.toUpperCase();
        if (priceType !== undefined) {
          if (!(PRICE_TYPES as readonly string[]).includes(priceType)) {
            return errorResult(`Invalid price_type. Use one of: ${PRICE_TYPES.join(', ')}.`);
          }
          changes.price_type = priceType as PriceType;
        }

        const rawImages = args?.image_paths;
        if (rawImages !== undefined && !Array.isArray(rawImages)) {
          return errorResult('image_paths must be an array of file paths.');
        }
        const imagePaths = rawImages?.map(String);

        if (Object.keys(changes).length === 0 && imagePaths === undefined) {
          return errorResult('Nothing to change: pass at least one field or image_paths.');
        }

        const updated = await client.updateAd(args.domain, adId, changes, imagePaths);
        return textResult({
          updated: true,
          changed_fields: Object.keys(changes),
          photos: imagePaths === undefined ? 'kept' : 'replaced',
          result: { ...updated, password: undefined },
        });
      }

      if (name === 'delete_ad') {
        if (!isDomain(args?.domain)) return errorResult('Invalid domain. Use "cz", "sk", "at", or "pl".');
        const adId = stringArg(args, 'ad_id');
        if (!adId) return errorResult('Missing ad_id.');
        return textResult({ deleted: true, result: await client.deleteAd(args.domain, adId) });
      }

      return errorResult(`Unknown tool: ${name}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        content: [
          {
            type: 'text',
            text: `Error: ${message}`,
          },
        ],
        isError: true,
      };
    }
  });

  return server;
}

export async function startServer(): Promise<void> {
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
