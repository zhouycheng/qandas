package qanda.backend.discovery

import org.apache.ibatis.annotations.Mapper
import org.apache.ibatis.annotations.Param
import qanda.backend.catalog.CategoryFilter
import java.time.Instant
import java.util.UUID

class RecommendedBankRow { var subjectId: UUID?=null;var bankId: UUID?=null }
@Mapper interface DiscoveryMapper {
    fun recommendationBanks(@Param("userId") userId: UUID,@Param("ids") ids: List<UUID>): List<RecommendedBankRow>
    fun clearFavorites(@Param("userId") userId: UUID, @Param("subjectId") subjectId: UUID?): Int
    fun favorite(@Param("userId") userId: UUID,@Param("questionId") questionId: UUID)
    fun unfavorite(@Param("userId") userId: UUID,@Param("questionId") questionId: UUID)
    fun recommendedSubjects(@Param("filter") filter: CategoryFilter,@Param("offset") offset: Int,@Param("limit") limit: Int): List<UUID>
    fun recommendedCount(@Param("filter") filter: CategoryFilter): Long
}
