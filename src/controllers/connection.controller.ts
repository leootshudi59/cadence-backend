import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { ThrottlerGuard } from "@nestjs/throttler";
import { ZodResponse } from "nestjs-zod";
import type { RequestAuth } from "../auth/types";
import { ApiProtectedOperation } from "../decorators/api-operation.decorator";
import { CurrentAuth } from "../decorators/current-auth.decorator";
import {
  ConnectionParamsDto,
  ConnectionStateResponseDto,
  DeleteConnectionResponseDto,
  GetConnectionsResponseDto,
  PostConnectionDto,
  type ConnectionStateResponse,
  type DeleteConnectionResponse,
  type GetConnectionsResponse,
} from "../dtos/connection";
import {
  connectionsResponse,
  connectionStateResponse,
} from "../mappers/api-response.mapper";
import { ConnectionService } from "../services/connection.service";

/**
 * Cadencer connections between accounts. Every answer is about the OTHER
 * person only (connection id, handle, display name), and being Cadencers grants
 * nothing else: no access to their travelers, health, dietary, medication or
 * documents.
 */
@ApiTags("connections")
@Controller("connections")
export class ConnectionController {
  constructor(private readonly connectionService: ConnectionService) {}

  @Post()
  // 30 requests a day per account; every attempt counts.
  @UseGuards(ThrottlerGuard)
  @Header("Cache-Control", "no-store")
  @ApiProtectedOperation(
    {
      operationId: "postConnection",
      summary:
        "Ask a person to be a Cadencer by their exact handle (accepts their request instead when they already asked you)",
    },
    { rateLimited: true },
  )
  @ZodResponse({
    type: ConnectionStateResponseDto,
    status: HttpStatus.CREATED,
  })
  async create(
    @CurrentAuth() auth: RequestAuth,
    @Body() input: PostConnectionDto,
  ): Promise<ConnectionStateResponse> {
    return connectionStateResponse(
      await this.connectionService.request(auth, input.handle),
    );
  }

  @Get()
  @Header("Cache-Control", "no-store")
  @ApiProtectedOperation({
    operationId: "getConnections",
    summary: "List my Cadencers, the requests to answer and the ones I sent",
  })
  @ZodResponse({ type: GetConnectionsResponseDto, status: HttpStatus.OK })
  async list(
    @CurrentAuth() auth: RequestAuth,
  ): Promise<GetConnectionsResponse> {
    return connectionsResponse(await this.connectionService.list(auth));
  }

  @Post(":connectionId/accept")
  @Header("Cache-Control", "no-store")
  @ApiProtectedOperation({
    operationId: "acceptConnection",
    summary: "Accept a request addressed to me",
  })
  @ZodResponse({ type: ConnectionStateResponseDto, status: HttpStatus.OK })
  async accept(
    @CurrentAuth() auth: RequestAuth,
    @Param() params: ConnectionParamsDto,
  ): Promise<ConnectionStateResponse> {
    return connectionStateResponse(
      await this.connectionService.accept(auth, params.connectionId),
    );
  }

  @Post(":connectionId/decline")
  @ApiProtectedOperation({
    operationId: "declineConnection",
    summary: "Decline a request addressed to me (the request is deleted)",
  })
  @ZodResponse({ type: DeleteConnectionResponseDto, status: HttpStatus.OK })
  async decline(
    @CurrentAuth() auth: RequestAuth,
    @Param() params: ConnectionParamsDto,
  ): Promise<DeleteConnectionResponse> {
    await this.connectionService.decline(auth, params.connectionId);

    return { deleted: true };
  }

  @Delete(":connectionId")
  @ApiProtectedOperation({
    operationId: "deleteConnection",
    summary: "Cancel my own pending request, or remove a Cadencer",
  })
  @ZodResponse({ type: DeleteConnectionResponseDto, status: HttpStatus.OK })
  async remove(
    @CurrentAuth() auth: RequestAuth,
    @Param() params: ConnectionParamsDto,
  ): Promise<DeleteConnectionResponse> {
    await this.connectionService.remove(auth, params.connectionId);

    return { deleted: true };
  }
}
