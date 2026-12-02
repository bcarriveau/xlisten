# xlisten -- built by FPP (scripts/fpp_install.sh, and on every FPP
# core upgrade via compileBinaries()) with:  make SRCDIR=/opt/fpp/src
# Same layout as FalconChristmas/fpp-LoRa.
SRCDIR ?= /opt/fpp/src
ifneq ($(MAKECMDGOALS),clean)
include $(SRCDIR)/makefiles/common/setup.mk
include $(SRCDIR)/makefiles/platform/*.mk
endif
SHLIB_EXT ?= so

all: libxlisten.$(SHLIB_EXT)

OBJECTS_xlisten_so += src/FPPPhoneSync.o src/SyncCore.o src/MiniServer.o
LIBS_xlisten_so += -L$(SRCDIR) -lfpp -ljsoncpp -lpthread
CXXFLAGS_src/FPPPhoneSync.o += -I$(SRCDIR) -Isrc
CXXFLAGS_src/SyncCore.o += -Isrc
CXXFLAGS_src/MiniServer.o += -Isrc

%.o: %.cpp Makefile
	$(CCACHE) $(CC) $(CFLAGS) $(CXXFLAGS) $(CXXFLAGS_$@) -MMD -MP -c $< -o $@

libxlisten.$(SHLIB_EXT): $(OBJECTS_xlisten_so) $(SRCDIR)/libfpp.$(SHLIB_EXT)
	$(CCACHE) $(CC) -shared $(CFLAGS_$@) $(OBJECTS_xlisten_so) $(LIBS_xlisten_so) $(LDFLAGS) -o $@

-include $(OBJECTS_xlisten_so:.o=.d)

clean:
	rm -f libxlisten.$(SHLIB_EXT) $(OBJECTS_xlisten_so) $(OBJECTS_xlisten_so:.o=.d)
