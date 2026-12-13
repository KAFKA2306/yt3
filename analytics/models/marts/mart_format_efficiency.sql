with per_format as (
    select
        c.profile,
        c.channel_id,
        c.channel_title,
        f.content_format,
        count(*) as video_count,
        sum(f.views) as total_views,
        avg(cast(f.views as double)) as avg_views_per_video,
        sum(coalesce(f.watch_time_hours, 0.0)) as total_watch_time_hours,
        avg(f.watch_time_hours) as avg_watch_time_hours_per_video,
        avg(f.average_view_duration_seconds) as avg_view_duration_seconds,
        avg(f.average_view_percentage) as avg_view_percentage,
        avg(f.first_3s_audience_watch_ratio) as avg_first_3s_watch_ratio,
        sum(coalesce(f.net_subscribers, 0)) as total_net_subscribers,
        avg(f.like_rate) as avg_like_rate
    from {{ ref('fact_video_performance') }} as f
    inner join {{ ref('dim_channel') }} as c
        on f.channel_id = c.channel_id
    where f.age_window = 'first_7d'
    group by
        c.profile,
        c.channel_id,
        c.channel_title,
        f.content_format
)
select
    profile || '::' || content_format as format_key,
    profile,
    channel_id,
    channel_title,
    content_format,
    video_count,
    total_views,
    avg_views_per_video,
    total_watch_time_hours,
    avg_watch_time_hours_per_video,
    avg_view_duration_seconds,
    avg_view_percentage,
    avg_first_3s_watch_ratio,
    total_net_subscribers,
    case
        when total_views > 0
        then (cast(total_net_subscribers as double) / cast(total_views as double)) * 1000.0
        else null
    end as subscribers_per_1000_views,
    case
        when total_views > 0
        then (total_watch_time_hours / cast(total_views as double)) * 1000.0
        else null
    end as watch_hours_per_1000_views,
    avg_like_rate
from per_format
order by profile, total_watch_time_hours desc
