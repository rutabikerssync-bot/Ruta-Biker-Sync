import fs from 'node:fs';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  ensureCanonicalPmtilesFiles,
  findRegionById,
  getAllRegions,
  getMapFilePath,
  isValidCustomRegionId,
  registerCustomRouteRegion
} from './offlineMaps.js';

const CustomRouteMapSchema = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(1).max(120),
  description: z.string().max(400).optional(),
  boundingBox: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  estimatedSizeMb: z.number().positive().max(2048).optional()
});

function sanitizeDownloadFilename(fileName: string): string {
  return fileName.replace(/[^A-Za-z0-9._-]/g, '_');
}

export interface RegisterOfflineMapRoutesOptions {
  mapsDir: string;
  requireUserId: (req: FastifyRequest, reply: FastifyReply) => string | null;
}

export function registerOfflineMapRoutes(
  app: FastifyInstance,
  { mapsDir, requireUserId }: RegisterOfflineMapRoutesOptions
): void {
  ensureCanonicalPmtilesFiles(mapsDir);

  app.get('/v1/maps/regions', async (req, reply) => {
    const uid = requireUserId(req, reply);
    if (!uid) return;
    return reply.code(200).send({
      success: true,
      regions: getAllRegions()
    });
  });

  app.post('/v1/maps/custom-route', async (req, reply) => {
    const uid = requireUserId(req, reply);
    if (!uid) return;

    const parsed = CustomRouteMapSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: 'name y boundingBox [minLat, minLng, maxLat, maxLng] son requeridos',
        details: parsed.error.flatten()
      });
    }

    const routeId = parsed.data.id ?? `custom-${Date.now()}`;
    if (!isValidCustomRegionId(routeId)) {
      return reply.code(400).send({
        error: 'INVALID_REGION_ID',
        message: 'El identificador de región solo puede contener minúsculas, dígitos, guiones y guiones bajos (2-64 caracteres)'
      });
    }

    const region = registerCustomRouteRegion(
      {
        id: routeId,
        name: parsed.data.name,
        description: parsed.data.description,
        boundingBox: parsed.data.boundingBox,
        estimatedSizeMb: parsed.data.estimatedSizeMb ?? 12.0
      },
      mapsDir
    );

    return reply.code(201).send({ success: true, region });
  });

  app.get('/v1/maps/regions/:id/download', async (req, reply) => {
    const uid = requireUserId(req, reply);
    if (!uid) return;

    const { id } = req.params as { id: string };
    const region = findRegionById(id);
    if (!region) {
      return reply.code(404).send({ error: 'NOT_FOUND', message: 'Región de mapa offline no encontrada' });
    }

    const filePath = getMapFilePath(mapsDir, region.fileName);
    if (!fs.existsSync(filePath)) {
      ensureCanonicalPmtilesFiles(mapsDir);
    }

    const stat = fs.statSync(filePath);
    const safeFileName = sanitizeDownloadFilename(region.fileName);

    reply.header('Accept-Ranges', 'bytes');
    reply.header('Content-Type', 'application/vnd.pmtiles');
    reply.header('Content-Disposition', `attachment; filename="${safeFileName}"`);

    const rangeHeader = req.headers.range;
    if (rangeHeader) {
      const match = rangeHeader.match(/bytes=(\d+)-(\d*)/);
      if (match) {
        const start = parseInt(match[1], 10);
        const end = match[2] ? parseInt(match[2], 10) : stat.size - 1;
        if (start >= stat.size || end >= stat.size || start > end) {
          reply.header('Content-Range', `bytes */${stat.size}`);
          return reply.code(416).send({ error: 'RANGE_NOT_SATISFIABLE' });
        }
        const chunkLength = end - start + 1;
        reply.code(206);
        reply.header('Content-Range', `bytes ${start}-${end}/${stat.size}`);
        reply.header('Content-Length', chunkLength);
        return reply.send(fs.createReadStream(filePath, { start, end }));
      }
    }

    reply.code(200);
    reply.header('Content-Length', stat.size);
    return reply.send(fs.createReadStream(filePath));
  });
}
