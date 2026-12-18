package io.github.heiheiskippy.paperwallethelper

import android.os.Build
import android.os.SystemClock
import android.util.Rational
import android.util.Size
import android.widget.FrameLayout
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.UseCaseGroup
import androidx.camera.core.ViewPort
import androidx.camera.core.resolutionselector.AspectRatioStrategy
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.WritableMap
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.UIManagerHelper
import com.facebook.react.uimanager.events.Event
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.vision.barcode.BarcodeScannerOptions
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.common.InputImage
import java.util.concurrent.Executors

class QrScannerView(private val reactContext: ThemedReactContext) :
  FrameLayout(reactContext), LifecycleOwner {

  private val registry = LifecycleRegistry(this)
  override val lifecycle: Lifecycle
    get() = registry

  private val preview = PreviewView(reactContext)
  private val decoder = Executors.newSingleThreadExecutor()
  private val scanner =
    BarcodeScanning.getClient(
      BarcodeScannerOptions.Builder()
        .setBarcodeFormats(Barcode.FORMAT_QR_CODE)
        .enableAllPotentialBarcodes()
        .build()
    )

  private var wanted = true
  private var attached = false
  private var opened = false
  private var layoutPending = false
  // Bumped on the main thread each time the camera opens; what follows belongs
  // to the analysis thread and starts over with each session.
  @Volatile private var session = 0
  private var seenSession = -1
  private var severalAt = 0L
  private var heard: String? = null
  private var heardTimes = 0
  private var heardAt = 0L

  init {
    addView(preview)
    registry.currentState = Lifecycle.State.CREATED
  }

  fun setActive(value: Boolean) {
    wanted = value
    sync()
  }

  override fun requestLayout() {
    super.requestLayout()
    if (layoutPending) {
      return
    }
    layoutPending = true
    post {
      layoutPending = false
      measure(
        MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY),
        MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY),
      )
      layout(left, top, right, bottom)
    }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    attached = true
    sync()
  }

  override fun onDetachedFromWindow() {
    attached = false
    sync()
    super.onDetachedFromWindow()
  }

  fun release() {
    attached = false
    wanted = false
    sync()
    registry.currentState = Lifecycle.State.DESTROYED
    decoder.shutdown()
    scanner.close()
  }

  private fun sync() {
    val shouldRun = attached && wanted
    if (shouldRun == opened) {
      return
    }
    opened = shouldRun
    if (shouldRun) {
      open(++session)
    } else {
      registry.currentState = Lifecycle.State.CREATED
    }
  }

  private fun open(mine: Int) {
    val future = ProcessCameraProvider.getInstance(reactContext)
    future.addListener(
      {
        // Closed or opened again while the provider was coming.
        if (mine != session || !opened) {
          return@addListener
        }
        val provider = future.get()
        val selector = CameraSelector.DEFAULT_BACK_CAMERA
        // The emulator camera restarts on every frame when the two streams differ in
        // size, so it gets one size for both. Real devices keep the defaults.
        val size =
          if (Build.HARDWARE == "ranchu" || Build.HARDWARE == "goldfish") {
            ResolutionSelector.Builder()
              .setResolutionStrategy(
                ResolutionStrategy(
                  Size(640, 480),
                  ResolutionStrategy.FALLBACK_RULE_CLOSEST_LOWER_THEN_HIGHER,
                )
              )
              .build()
          } else {
            null
          }
        val stream =
          Preview.Builder()
            .apply { size?.let { setResolutionSelector(it) } }
            .build()
            .also { it.setSurfaceProvider(preview.surfaceProvider) }
        val analysis =
          ImageAnalysis.Builder()
            .setResolutionSelector(size ?: ANALYSIS_SIZE)
            .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
            .build()
            .also { it.setAnalyzer(decoder) { image -> scan(image, mine) } }

        // The shared view port makes each analysis frame's crop rect the part
        // the user sees, so the aim below lines up with the on-screen frame.
        val port =
          preview.viewPort
            ?: ViewPort.Builder(Rational(1, 1), preview.display?.rotation ?: 0).build()
        val group = UseCaseGroup.Builder().setViewPort(port).addUseCase(stream).addUseCase(analysis).build()

        provider.unbindAll()
        registry.currentState = Lifecycle.State.RESUMED
        provider.bindToLifecycle(this, selector, group)
      },
      ContextCompat.getMainExecutor(reactContext),
    )
  }

  // Only what the user sees is decoded, in grey: a third of the pixels, which a
  // slow phone decodes far faster.
  // mine is the session that bound this analyzer: frames of a camera opened
  // before are dropped.
  private fun scan(image: ImageProxy, mine: Int) {
    if (mine != session) {
      image.close()
      return
    }
    val crop = image.cropRect
    val side = minOf(crop.width(), crop.height()) and 1.inv()
    val left = (crop.left + (crop.width() - side) / 2) and 1.inv()
    val top = (crop.top + (crop.height() - side) / 2) and 1.inv()
    val plane = image.planes[0]
    val nv21 = ByteArray(side * side * 3 / 2)
    for (row in 0 until side) {
      plane.buffer.position((top + row) * plane.rowStride + left)
      plane.buffer.get(nv21, row * side, side)
    }
    nv21.fill(128.toByte(), side * side)
    val rotation = image.imageInfo.rotationDegrees
    image.close()

    val task = scanner.process(InputImage.fromByteArray(nv21, side, side, rotation, InputImage.IMAGE_FORMAT_NV21))
    val codes =
      try {
        Tasks.await(task)
      } catch (_: Exception) {
        return
      }
    // Only a code centred in the aim counts, and never one of several: a code
    // held beside the one being aimed at must not be read in its place. Codes
    // that could not be decoded count too. The aim is a centred square, so the
    // frame's rotation does not move it.
    val margin = side * (1 - AIM) / 2
    val aimed =
      codes.filter { code ->
        val box = code.boundingBox ?: return@filter false
        box.exactCenterX() in margin..(side - margin) && box.exactCenterY() in margin..(side - margin)
      }
    // The decoder sometimes misses one of two codes for a frame. So nothing is
    // read in the camera's first second nor within a second of a frame that held
    // several, and a still code must be the only one in the aim in CONFIRM
    // frames before it is read; frames with no code in between do not count
    // against it unless a second passes. An undecoded code comes with an empty
    // value. The parts of an animated QR differ frame by frame and are
    // checked by their reader instead.
    val now = SystemClock.elapsedRealtime()
    if (mine != seenSession) {
      seenSession = mine
      severalAt = now
      heard = null
      heardTimes = 0
    }
    if (aimed.size > 1) {
      severalAt = now
      heard = null
      heardTimes = 0
      return
    }
    val value = aimed.singleOrNull()?.rawValue?.takeIf { it.isNotEmpty() } ?: return
    if (value != heard || now - heardAt > SEVERAL_MS) {
      heard = value
      heardTimes = 0
    }
    heardTimes++
    heardAt = now
    if (now - severalAt < SEVERAL_MS || (heardTimes < CONFIRM && !ANIMATED_PART.containsMatchIn(value))) {
      return
    }
    emit(value, mine)
  }

  private fun emit(value: String, from: Int) {
    post {
      if (from != session || !opened) {
        return@post
      }
      val dispatcher = UIManagerHelper.getEventDispatcherForReactTag(reactContext, id)
      if (dispatcher == null) {
        return@post
      }

      dispatcher.dispatchEvent(QrCodeEvent(UIManagerHelper.getSurfaceId(this), id, value))
    }
  }
}

// The on-screen aim's share of the camera's width (ScanScreen.tsx styles.aim).
private const val AIM = 0.64f

private const val SEVERAL_MS = 1000L

private const val CONFIRM = 3

// One part of a multi-part UR, "ur:<type>/<seq>-<total>/..." (upper case in a QR).
private val ANIMATED_PART = Regex("^ur:[^/]+/\\d+-\\d+/", RegexOption.IGNORE_CASE)

// Dense animated QR codes need more pixels per module than the 640x480 default;
// 16:9 keeps the decoded square at 720x720 (94ms per frame on a Galaxy Note8).
private val ANALYSIS_SIZE =
  ResolutionSelector.Builder()
    .setAspectRatioStrategy(AspectRatioStrategy.RATIO_16_9_FALLBACK_AUTO_STRATEGY)
    .setResolutionStrategy(
      ResolutionStrategy(Size(1280, 720), ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER)
    )
    .build()

class QrCodeEvent(surfaceId: Int, viewId: Int, private val value: String) :
  Event<QrCodeEvent>(surfaceId, viewId) {

  override fun getEventName() = NAME

  override fun canCoalesce() = false

  override fun getEventCategory(): Int = DISCRETE

  override fun getEventData(): WritableMap =
    Arguments.createMap().apply { putString("value", value) }

  companion object {
    const val NAME = "topQrCode"

    private const val DISCRETE = 3
  }
}
