package com.chomusuke.app

import android.app.PendingIntent
import android.content.Intent
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService

/**
 * Owns the player, so music keeps going with the screen off or the app in the background. Media3 runs it as a
 * foreground service while something plays and publishes the session to the lock screen, notification, headset and
 * Bluetooth controls. The page drives it through [PlayerPlugin].
 */
class PlaybackService : MediaSessionService() {
  private var session: MediaSession? = null

  override fun onCreate() {
    super.onCreate()
    val music = AudioAttributes.Builder()
      .setUsage(C.USAGE_MEDIA)
      .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
      .build()
    val player = ExoPlayer.Builder(this)
      .setAudioAttributes(music, /* handleAudioFocus = */ true)
      .setHandleAudioBecomingNoisy(true)
      // Network, not just CPU: rqbit keeps fetching the rest of the track from peers while the screen is off.
      .setWakeMode(C.WAKE_MODE_NETWORK)
      .build()
    val openApp = PendingIntent.getActivity(
      this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE
    )
    session = MediaSession.Builder(this, player).setSessionActivity(openApp).build()
  }

  override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? = session

  override fun onDestroy() {
    session?.run {
      player.release()
      release()
    }
    session = null
    super.onDestroy()
  }
}
