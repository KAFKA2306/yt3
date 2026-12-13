select
    cast(channel_id as varchar) || '::' || cast(snapshot_date as varchar) as channel_snapshot_key,
    cast(channel_id as varchar) as channel_id,
    cast(snapshot_date as date) as snapshot_date,
    cast(subscriber_count as bigint) as subscriber_count,
    cast(total_view_count as bigint) as total_view_count,
    cast(video_count as bigint) as video_count,
    cast(long_uploads_status as varchar) as long_uploads_status,
    cast(vod_watch_time_hours_365d as double) as vod_watch_time_hours_365d,
    cast(shorts_watch_time_hours_365d as double) as shorts_watch_time_hours_365d,
    cast(total_watch_time_hours_365d as double) as total_watch_time_hours_365d,
    cast(shorts_views_90d as bigint) as shorts_views_90d,
    cast(shorts_engaged_views_90d as bigint) as shorts_engaged_views_90d,
    cast(vod_views_90d as bigint) as vod_views_90d,
    cast(net_subscribers_30d as bigint) as net_subscribers_30d,
    cast(views_30d as bigint) as views_30d,
    cast(watch_time_hours_30d as double) as watch_time_hours_30d,
    cast(recorded_at as varchar) as recorded_at
from {{ source('yt3_raw', 'youtube_channel_ypp_snapshots') }}
