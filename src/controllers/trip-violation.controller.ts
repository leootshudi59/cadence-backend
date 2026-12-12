import { Controller, Get, HttpStatus, Param } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { ZodResponse } from "nestjs-zod";
import type { RequestAuth } from "../auth/types";
import { ApiProtectedOperation } from "../decorators/api-operation.decorator";
import { CurrentAuth } from "../decorators/current-auth.decorator";
import {
  ListTripViolationsParamsDto,
  ListTripViolationsResponseDto,
  type ViolationResponse,
} from "../dtos/violation";
import { violationResponse } from "../mappers/api-response.mapper";
import { TripViolationService } from "../services/trip-violation.service";

@ApiTags("violations")
@Controller("trips/:tripId/violations")
export class TripViolationController {
  constructor(private readonly tripViolationService: TripViolationService) {}

  @Get()
  @ApiProtectedOperation({
    operationId: "listTripViolations",
    summary: "Compute the rule violations of a visible trip",
  })
  @ZodResponse({
    type: ListTripViolationsResponseDto,
    status: HttpStatus.OK,
  })
  async findAll(
    @CurrentAuth() auth: RequestAuth,
    @Param() params: ListTripViolationsParamsDto,
  ): Promise<ViolationResponse[]> {
    const violations = await this.tripViolationService.findByTripId(
      auth,
      params.tripId,
    );

    return violations.map(violationResponse);
  }
}
