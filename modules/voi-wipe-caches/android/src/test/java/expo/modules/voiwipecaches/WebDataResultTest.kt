package expo.modules.voiwipecaches

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WebDataResultTest {
  @Test
  fun supportedWithNoFailuresIsCleared() {
    assertTrue(webDataCleared(failures = 0, browsingDataSupported = true))
  }

  @Test
  fun unsupportedWithNoFailuresIsNotCleared() {
    // The fallback ran every call without a throw, but IndexedDB, OPFS and
    // service workers remain.
    assertFalse(webDataCleared(failures = 0, browsingDataSupported = false))
  }

  @Test
  fun supportedWithAFailureIsNotCleared() {
    assertFalse(webDataCleared(failures = 1, browsingDataSupported = true))
  }
}
