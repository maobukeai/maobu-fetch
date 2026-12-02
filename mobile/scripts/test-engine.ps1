[CmdletBinding()]
param([string]$Device = 'emulator-5554')
$ErrorActionPreference = 'Stop'
$sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { Join-Path $env:LOCALAPPDATA 'Android\Sdk' }
$adb = Join-Path $sdk 'platform-tools\adb.exe'
$runner = 'app.maobu.fetch.debug.test/app.maobu.fetch.EngineSmokeRunner'

function Invoke-EngineCheck([string[]]$Extra) {
    $output = & $adb -s $Device shell am instrument -w -r @Extra $runner
    $output
    if ($LASTEXITCODE -ne 0 -or $output -notcontains 'INSTRUMENTATION_CODE: -1') {
        throw 'Android engine instrumentation failed.'
    }
}

Invoke-EngineCheck @()
Invoke-EngineCheck @('-e', 'mode', 'reopen')
Invoke-EngineCheck @('-e', 'mode', 'bt_completed_subtitles')
Invoke-EngineCheck @('-e', 'mode', 'composer_and_tags_bridge')

# Generate known video and audio at test time. Only the installed test APK receives these bytes.
$prefix = Join-Path ([IO.Path]::GetTempPath()) ('maobu-engine-' + [guid]::NewGuid().ToString('N'))
$video = "$prefix-video.mp4"
$audio = "$prefix-audio.mp4"
$pausedSeek = "$prefix-paused-seek.mp4"
try {
    & ffmpeg -nostdin -v error -f lavfi -i 'color=c=blue:s=32x32:r=4' -t 1 -an -c:v libx264 -pix_fmt yuv420p -threads 1 -movflags '+frag_keyframe+empty_moov+default_base_moof' $video
    if ($LASTEXITCODE -ne 0) { throw 'Could not create the test video.' }
    & ffmpeg -nostdin -v error -f lavfi -i 'sine=frequency=300:sample_rate=16000' -t 1 -vn -c:a aac -b:a 16k -movflags '+frag_keyframe+empty_moov+default_base_moof' $audio
    if ($LASTEXITCODE -ne 0) { throw 'Could not create the test audio.' }
    $video64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($video))
    $audio64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($audio))
    Invoke-EngineCheck @('-e','mode','dash','-e','video',$video64,'-e','audio',$audio64)
    foreach ($phase in @('tracks_new','tracks_resume','tracks_alternates')) {
        Invoke-EngineCheck @('-e','mode',$phase,'-e','video',$video64,'-e','audio',$audio64)
    }
    & ffmpeg -nostdin -v error -i $video -map 0:v:0 -c copy -movflags '+frag_keyframe+delay_moov+default_base_moof+skip_trailer' "$prefix-edit-video.mp4"
    if ($LASTEXITCODE -ne 0) { throw 'Could not create the fragmented edit-list fixture.' }
    $editVideo = [Convert]::ToBase64String([IO.File]::ReadAllBytes("$prefix-edit-video.mp4"))
    Invoke-EngineCheck @('-e','mode','tracks_edit','-e','video',$editVideo,'-e','audio',$audio64)
    & ffmpeg -nostdin -v error -i $video -map 0:v:0 -c copy "$prefix-flat-video.mp4"
    if ($LASTEXITCODE -ne 0) { throw 'Could not create the progressive video.' }
    & ffmpeg -nostdin -v error -i $audio -map 0:a:0 -c copy "$prefix-flat-audio.mp4"
    if ($LASTEXITCODE -ne 0) { throw 'Could not create the progressive audio.' }
    $flatVideo = [Convert]::ToBase64String([IO.File]::ReadAllBytes("$prefix-flat-video.mp4"))
    $flatAudio = [Convert]::ToBase64String([IO.File]::ReadAllBytes("$prefix-flat-audio.mp4"))
    Invoke-EngineCheck @('-e','mode','tracks_full','-e','video',$flatVideo,'-e','audio',$flatAudio)
    Invoke-EngineCheck @('-e','mode','hls_tracks','-e','video',$video64,'-e','audio',$audio64)
    & ffmpeg -nostdin -v error -i $video -map 0:v:0 -c copy -f mpegts "$prefix-video.ts"
    if ($LASTEXITCODE -ne 0) { throw 'Could not create the TS video.' }
    & ffmpeg -nostdin -v error -i $audio -map 0:a:0 -c copy -f adts "$prefix-audio.aac"
    if ($LASTEXITCODE -ne 0) { throw 'Could not create the ADTS audio.' }
    $video64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes("$prefix-video.ts"))
    $audio64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes("$prefix-audio.aac"))
    Invoke-EngineCheck @('-e','mode','hls_tracks','-e','video',$video64,'-e','audio',$audio64)
    & ffmpeg -nostdin -v error `
        -f lavfi -i 'color=red:s=128x96:r=10:d=3' `
        -f lavfi -i 'color=green:s=128x96:r=10:d=3' `
        -f lavfi -i 'color=blue:s=128x96:r=10:d=3' `
        -filter_complex '[0:v][1:v][2:v]concat=n=3:v=1:a=0' -an -c:v libx264 `
        -profile:v baseline -pix_fmt yuv420p -g 10 -keyint_min 10 -sc_threshold 0 -threads 1 $pausedSeek
    if ($LASTEXITCODE -ne 0) { throw 'Could not create the paused-seek color fixture.' }
    $pausedSeek64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($pausedSeek))
    Invoke-EngineCheck @('-e','mode','paused_video_seek','-e','paused_seek_mp4',$pausedSeek64)
} finally {
    foreach ($path in @($audio,$video,$pausedSeek,"$prefix-video.ts","$prefix-audio.aac","$prefix-flat-video.mp4","$prefix-flat-audio.mp4","$prefix-edit-video.mp4")) {
        if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path }
    }
}
