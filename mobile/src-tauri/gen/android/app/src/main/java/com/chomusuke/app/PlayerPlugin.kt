package com.chomusuke.app

import android.app.Activity
import android.content.ComponentName
import android.webkit.WebView
import androidx.core.content.ContextCompat
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import com.google.common.util.concurrent.ListenableFuture

@InvokeArg
class Track {
  lateinit var url: String
  var title: String? = null
  var artist: String? = null
}

@InvokeArg
class QueueArgs {
  lateinit var tracks: Array<Track>
  var start: Int = 0
}

@InvokeArg
class SeekArgs {
  /** Seconds, like the web player's `currentTime`. */
  var position: Double = 0.0
}

/**
 * The page's remote control for [PlaybackService]. Commands go to the service through a Media3 controller; every
 * player change comes back as a `state` event. Position is only sent on changes, so the page advances it locally while
 * `playing` is true.
 */
@TauriPlugin
class PlayerPlugin(private val activity: Activity) : Plugin(activity) {
  private lateinit var controller: ListenableFuture<MediaController>

  override fun load(webView: WebView) {
    val token = SessionToken(activity, ComponentName(activity, PlaybackService::class.java))
    controller = MediaController.Builder(activity, token).buildAsync()
    controller.addListener({
      controller.get().addListener(object : Player.Listener {
        override fun onEvents(player: Player, events: Player.Events) {
          trigger("state", state(player))
        }
      })
    }, ContextCompat.getMainExecutor(activity))
  }

  override fun onDestroy() {
    MediaController.releaseFuture(controller)
  }

  /** Runs on the main thread once the service is connected, as Media3 requires. */
  private fun withPlayer(invoke: Invoke, action: (MediaController) -> Unit) {
    controller.addListener({
      try {
        action(controller.get())
        invoke.resolve()
      } catch (e: Exception) {
        invoke.reject(e.message ?: e.toString())
      }
    }, ContextCompat.getMainExecutor(activity))
  }

  @Command
  fun setQueue(invoke: Invoke) {
    val args = invoke.parseArgs(QueueArgs::class.java)
    val items = args.tracks.map { track ->
      val metadata = MediaMetadata.Builder().setTitle(track.title).setArtist(track.artist).build()
      MediaItem.Builder().setUri(track.url).setMediaMetadata(metadata).build()
    }
    withPlayer(invoke) { player ->
      player.setMediaItems(items, args.start, 0)
      player.prepare()
      player.play()
    }
  }

  @Command
  fun play(invoke: Invoke) = withPlayer(invoke) { it.play() }

  @Command
  fun pause(invoke: Invoke) = withPlayer(invoke) { it.pause() }

  @Command
  fun seek(invoke: Invoke) {
    val args = invoke.parseArgs(SeekArgs::class.java)
    withPlayer(invoke) { it.seekTo((args.position * 1000).toLong()) }
  }

  private fun state(player: Player): JSObject {
    val duration = player.duration
    return JSObject()
      .put("playing", player.isPlaying)
      .put("playWhenReady", player.playWhenReady)
      .put("buffering", player.playbackState == Player.STATE_BUFFERING)
      .put("ended", player.playbackState == Player.STATE_ENDED)
      .put("position", player.currentPosition / 1000.0)
      .put("duration", if (duration == C.TIME_UNSET) 0.0 else duration / 1000.0)
      .put("buffered", player.bufferedPosition / 1000.0)
      .put("index", player.currentMediaItemIndex)
      .put("title", player.mediaMetadata.title?.toString())
      .put("error", player.playerError?.message)
  }
}
