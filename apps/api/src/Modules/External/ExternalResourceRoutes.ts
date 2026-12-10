import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { ServiceContainer } from "../../Composition/ServiceContainer.js";
import { catalogRoutes } from "./CatalogRoutes.js";
import { entityRoutes } from "./EntityRoutes.js";
import { taskRoutes } from "./TaskRoutes.js";
import { uploadRoutes } from "./UploadRoutes.js";
import { webhookRoutes } from "./WebhookRoutes.js";

/** Resource endpoints under /external/v1 (catalog, entities, tasks, comments, uploads, previews, webhooks). Auth is already done. */
export const externalResourceRoutes: FastifyPluginAsyncZod<{ services: ServiceContainer }> = async (application, { services }) => {
    await application.register(catalogRoutes, { services });
    await application.register(entityRoutes, { services });
    await application.register(taskRoutes, { services });
    await application.register(uploadRoutes, { services });
    await application.register(webhookRoutes, { services });
};
