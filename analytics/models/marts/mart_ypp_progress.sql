with latest_snapshot as (
    select
        channel_id,
        snapshot_date,
        subscriber_count,
        total_view_count,
        video_count,
        long_uploads_status,
        vod_watch_time_hours_365d,
        shorts_watch_time_hours_365d,
        total_watch_time_hours_365d,
        shorts_views_90d,
        shorts_engaged_views_90d,
        vod_views_90d,
        net_subscribers_30d,
        views_30d,
        watch_time_hours_30d,
        recorded_at,
        row_number() over (
            partition by channel_id
            order by snapshot_date desc, recorded_at desc
        ) as rn
    from {{ ref('stg_youtube_channel_ypp_snapshots') }}
),
current_ypp as (
    select * from latest_snapshot where rn = 1
),
base as (
    select
        c.profile,
        c.bucket,
        c.channel_id,
        c.channel_title,
        y.snapshot_date,
        y.subscriber_count,
        y.total_view_count,
        y.video_count,
        y.long_uploads_status,
        case
            when y.long_uploads_status is null then null
            else lower(y.long_uploads_status) = 'allowed'
        end as custom_thumbnail_and_long_upload_allowed,
        y.vod_watch_time_hours_365d,
        y.shorts_watch_time_hours_365d,
        y.total_watch_time_hours_365d,
        y.shorts_views_90d,
        y.shorts_engaged_views_90d,
        y.vod_views_90d,
        y.net_subscribers_30d,
        case
            when y.net_subscribers_30d is null then null
            else cast(y.net_subscribers_30d as double) / 30.0
        end as daily_net_subscribers_30d,
        y.views_30d,
        y.watch_time_hours_30d,
        case
            when y.watch_time_hours_30d is null then null
            else y.watch_time_hours_30d / 30.0
        end as daily_watch_time_hours_30d,
        500 as ypp_tier1_target_subscribers,
        3000.0 as ypp_tier1_target_watch_hours,
        3000000 as ypp_tier1_target_shorts_views,
        c.ypp_target_subscribers as ypp_tier2_target_subscribers,
        cast(c.ypp_target_watch_hours as double) as ypp_tier2_target_watch_hours,
        10000000 as ypp_tier2_target_shorts_views,
        case
            when y.subscriber_count is null then null
            else least(100.0, (cast(y.subscriber_count as double) / 500.0) * 100.0)
        end as ypp_tier1_sub_progress_pct,
        case
            when y.vod_watch_time_hours_365d is null then null
            else least(100.0, (y.vod_watch_time_hours_365d / 3000.0) * 100.0)
        end as ypp_tier1_watch_hours_progress_pct,
        case
            when y.shorts_views_90d is null then null
            else least(100.0, (cast(y.shorts_views_90d as double) / 3000000.0) * 100.0)
        end as ypp_tier1_shorts_progress_pct,
        case
            when y.subscriber_count is null then null
            else least(
                100.0,
                (cast(y.subscriber_count as double) / nullif(cast(c.ypp_target_subscribers as double), 0)) * 100.0
            )
        end as ypp_tier2_sub_progress_pct,
        case
            when y.vod_watch_time_hours_365d is null then null
            else least(
                100.0,
                (y.vod_watch_time_hours_365d / nullif(cast(c.ypp_target_watch_hours as double), 0)) * 100.0
            )
        end as ypp_tier2_watch_hours_progress_pct,
        case
            when y.shorts_views_90d is null then null
            else least(100.0, (cast(y.shorts_views_90d as double) / 10000000.0) * 100.0)
        end as ypp_tier2_shorts_progress_pct
    from {{ ref('dim_channel') }} as c
    left join current_ypp as y
        on c.channel_id = y.channel_id
)
select
    *,
    case
        when ypp_tier1_sub_progress_pct is null then null
        else least(
            ypp_tier1_sub_progress_pct,
            greatest(
                coalesce(ypp_tier1_watch_hours_progress_pct, 0.0),
                coalesce(ypp_tier1_shorts_progress_pct, 0.0)
            )
        )
    end as ypp_tier1_overall_readiness_pct,
    case
        when ypp_tier2_sub_progress_pct is null then null
        else least(
            ypp_tier2_sub_progress_pct,
            greatest(
                coalesce(ypp_tier2_watch_hours_progress_pct, 0.0),
                coalesce(ypp_tier2_shorts_progress_pct, 0.0)
            )
        )
    end as ypp_tier2_overall_readiness_pct,
    case
        when subscriber_count is null or daily_net_subscribers_30d is null or daily_net_subscribers_30d <= 0 then null
        when subscriber_count >= 500 then 0.0
        else (500.0 - cast(subscriber_count as double)) / daily_net_subscribers_30d
    end as estimated_days_to_tier1_subs,
    case
        when subscriber_count is null or daily_net_subscribers_30d is null or daily_net_subscribers_30d <= 0 then null
        when subscriber_count >= ypp_tier2_target_subscribers then 0.0
        else (cast(ypp_tier2_target_subscribers as double) - cast(subscriber_count as double)) / daily_net_subscribers_30d
    end as estimated_days_to_tier2_subs
from base
order by profile
